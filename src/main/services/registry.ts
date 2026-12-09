/** Registers the heavier services lazily so the window appears fast. */
export async function registerServices(): Promise<void> {
  const { registerMediaIpc } = await import("./media");
  registerMediaIpc();
  const { registerProjectIpc } = await import("./project");
  registerProjectIpc();
}
