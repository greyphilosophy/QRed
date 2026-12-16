export function check(condition) {
  if (!condition) throw new Error("Unsupported credential profile");
}

export function record(value, required, optional = []) {
  check(value && Object.getPrototypeOf(value) === Object.prototype);
  check(required.every(name => Object.hasOwn(value, name)));
  check(Object.keys(value).every(name => required.includes(name) || optional.includes(name)));
}

export function plain(value) {
  check(typeof value === "string" && value.trim() && value.length <= 256 && !/[\p{Cc}\p{Bidi_Control}\uFFFD]/u.test(value));
  return value;
}

export function timestamp(value) {
  check(/^\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,3})?Z$/.test(plain(value)));
  const ms = Date.parse(value);
  check(Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === value.slice(0, 10));
  return ms;
}
