export class PageLayoutError extends Error {
  constructor(problems) {
    const ordered = [...problems].sort((a, b) => a.pageNumber - b.pageNumber);
    super(ordered.map(({ pageNumber, reason }) => `Page ${pageNumber}: ${reason}`).join(" "));
    this.name = "PageLayoutError";
    this.pageProblems = ordered;
  }
}
