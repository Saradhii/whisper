// JS face of the local memory module (modules/whisper-memory/): hands what
// native code has freed back to the phone. Call it after freeing something
// large. It never fails; where the module is missing it does nothing.
import { requireOptionalNativeModule } from 'expo-modules-core';

const memory = requireOptionalNativeModule<{ giveBack(): Promise<boolean> }>('WhisperMemory');

export async function giveBack(): Promise<void> {
  await memory?.giveBack().catch(() => {});
}
