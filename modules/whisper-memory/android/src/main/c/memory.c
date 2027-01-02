#include <dlfcn.h>
#include <jni.h>

// From bionic's <malloc.h>. mallopt is there from Android 8, M_PURGE from 9 and
// M_PURGE_ALL from 14, and it returns 0 for an option it does not know.
#define PURGE (-101)
#define PURGE_ALL (-104)

JNIEXPORT jboolean JNICALL
Java_expo_modules_whispermemory_WhisperMemoryModule_purge(JNIEnv *env, jobject self) {
  (void)env;
  (void)self;
  int (*option)(int, int) = (int (*)(int, int))dlsym(RTLD_DEFAULT, "mallopt");
  return option && (option(PURGE_ALL, 0) || option(PURGE, 0));
}
