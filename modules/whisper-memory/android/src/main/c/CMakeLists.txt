cmake_minimum_required(VERSION 3.22.1)
project(whispermemory C)

add_library(whispermemory SHARED memory.c)
target_compile_options(whispermemory PRIVATE -Os -Wall -Wextra)
target_link_libraries(whispermemory dl)
