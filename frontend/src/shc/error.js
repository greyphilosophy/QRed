export class HealthCardError extends Error {
  constructor(code = "format") {
    super("Unusable SMART Health Card");
    this.code = code;
  }
}

export function check(condition, code) {
  if (!condition) throw new HealthCardError(code);
}
