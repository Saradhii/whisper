#!/usr/bin/env python3
"""A slow line for the emulator: an HTTP proxy that lets through so much a second.

  slow.py <port> <bytes per second>     SIGUSR1: from now on, no limit

Android has a setting for this (ingress_rate_limit_in_bytes_per_second), but
with it the same download ran at 5 MB/s one time and at 16 the next.
"""
import asyncio
import signal
import sys
from urllib.parse import urlsplit

PORT, RATE = int(sys.argv[1]), float(sys.argv[2])
CHUNK = 16 * 1024
free_at = 0.0
limited = True


async def wait_for_turn(size):
    """All connections share the one line."""
    global free_at
    if not limited:
        return
    now = asyncio.get_running_loop().time()
    free_at = max(free_at, now) + size / RATE
    await asyncio.sleep(free_at - now)


async def copy(source, sink, slowly):
    try:
        while data := await source.read(CHUNK):
            if slowly:
                await wait_for_turn(len(data))
            sink.write(data)
            await sink.drain()
        if sink.can_write_eof():
            sink.write_eof()
    except (OSError, asyncio.IncompleteReadError):
        sink.close()


async def serve(reader, writer):
    there = None
    try:
        head = await reader.readuntil(b"\r\n\r\n")
        first, _, rest = head.partition(b"\r\n")
        method, target, version = first.decode("latin-1").split(" ", 2)
        if method == "CONNECT":
            host, _, port = target.rpartition(":")
            hello = b""
        else:  # plain HTTP, such as Android's check whether a network has internet
            url = urlsplit(target)
            host, port = url.hostname, url.port or 80
            path = (url.path or "/") + (f"?{url.query}" if url.query else "")
            kept = [l for l in rest.split(b"\r\n") if l and not l.lower().startswith((b"connection:", b"proxy-connection:"))]
            hello = b"\r\n".join([f"{method} {path} {version}".encode("latin-1"), *kept, b"Connection: close", b"", b""])
        back, there = await asyncio.open_connection(host.strip("[]"), int(port))
        if hello:
            there.write(hello)
        else:
            writer.write(b"HTTP/1.1 200 Connection established\r\n\r\n")
        await asyncio.gather(copy(reader, there, False), copy(back, writer, True))
    except (OSError, ValueError, asyncio.IncompleteReadError, asyncio.LimitOverrunError) as e:
        print("slow.py:", type(e).__name__, e, file=sys.stderr, flush=True)
        if there is None and not writer.is_closing():
            writer.write(b"HTTP/1.1 502 Bad Gateway\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")
    finally:
        for w in (writer, there):
            if w is not None:
                w.close()


def lift():
    global limited
    limited = False


async def main():
    asyncio.get_running_loop().add_signal_handler(signal.SIGUSR1, lift)
    server = await asyncio.start_server(serve, "127.0.0.1", PORT)
    async with server:
        await server.serve_forever()


asyncio.run(main())
