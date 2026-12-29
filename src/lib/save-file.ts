/** A phone or tablet: a downloaded file is hard to find again there, the share sheet is not. */
const isTouchDevice = () => window.matchMedia("(pointer: coarse)").matches;

/**
 * Hands a file made in this page to the user: the system's share sheet on a phone or tablet that can share
 * files, a plain download anywhere else and when sharing fails. Nothing is uploaded. Closing the sheet is
 * the user's choice, not a failure.
 */
export async function saveFile(file: File): Promise<void> {
  if (isTouchDevice() && navigator.canShare?.({ files: [file] })) {
    try {
      return await navigator.share({ files: [file] });
    } catch (error) {
      if (error instanceof Error && error.name === "AbortError") return;
    }
  }
  const url = URL.createObjectURL(file);
  const link = document.createElement("a");
  link.href = url;
  link.download = file.name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
