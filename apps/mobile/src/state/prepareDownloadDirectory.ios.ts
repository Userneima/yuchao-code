import { requireNativeModule } from "expo";

export async function prepareDownloadDirectory() {
  await requireNativeModule<{ prepareDownloadDirectory(): Promise<void> }>(
    "T3NativeControls",
  ).prepareDownloadDirectory();
}
