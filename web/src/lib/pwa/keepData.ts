/**
 * Asks the browser not to delete this app's data when the device runs low on space. Without it a browser may take back
 * everything a site has stored: the practice record together with the flops that were opened. Only the installed app
 * asks, at every start: Safari and Chrome decide without a question to the user (being on the home screen is what
 * Safari goes by), while in a tab some browsers would open a dialog. Resolves to whether the data is kept.
 */
export async function keepData(installed: boolean, storage: Partial<Pick<StorageManager, "persisted" | "persist">> | undefined): Promise<boolean> {
  if (!installed || !storage?.persist) return false;
  try {
    return (await storage.persisted?.()) || (await storage.persist());
  } catch {
    return false;
  }
}
