/** Registers the heavier services lazily so the window appears fast. */
export async function registerServices(): Promise<void> {
  const { registerMediaIpc } = await import("./media");
  registerMediaIpc();
  const { registerProjectIpc } = await import("./project");
  registerProjectIpc();
  const { registerShareIpc } = await import("./share");
  registerShareIpc();
  const { registerUpdaterIpc } = await import("./updater");
  registerUpdaterIpc();
  const { registerAiIpc } = await import("./ai");
  registerAiIpc();
  const { registerPhotoIpc } = await import("./photo");
  registerPhotoIpc();
}
