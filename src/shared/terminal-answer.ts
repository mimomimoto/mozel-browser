// Tells what a terminal answers to its program from what the user types.

/** Whether input from a terminal's view is the terminal answering its program (a cursor position report, device attributes, a mode, a size, a focus event, a colour query) rather than the user typing: such input does not mean the user took it back. */
export function terminalAnswer(data: string): boolean {
  // eslint-disable-next-line no-control-regex
  return /^(?:\u001b\[[?>=]?[\d;]*(?:[Rcnt]|\$y)|\u001b\[[IO]|\u001b\][\d;]*;[^\u0007\u001b]*(?:\u0007|\u001b\\)|\u001bP[^\u001b]*\u001b\\)+$/.test(data);
}
