import originalSvg from "./assets/example/harbor-original.svg?raw";
import changedSvg from "./assets/example/harbor-changed.svg?raw";

const svgUrl = svg => `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
const originalUrl = svgUrl(originalSvg), changedUrl = svgUrl(changedSvg);

// Fictional, fixed sample made with createQRedSeals and a disposable signing key.
// The private key is not included. This sample key establishes no issuer identity.
export const EXAMPLE_PUBLIC_KEY = "U_FN5J9S2qKp4e-4YLATGfkOS_6beR28hFdByiXi2oU";
export const EXAMPLE_SEALS = Object.freeze(["https://qred.org/#QRED3:UVJTMwoAAAGiH3OcAE2Ad0a3O16qOVXMK-jvUZcSMkcPzJ0qd6-PYZB9epP7xbo29zM1BgUDl9j2yUA7OImbAPWQtVyrCXkIwsP1WH_ed7vAGIJ2CXicNc5BCsIwEEbhfU7xX8ASgyBkp4gUN9bqBabtqKFJpiSp4u1F1O1bPL4zhckzBunnwLGomlInCU9JY77LpLYio4s39BKvLgUqTqLaUWGLpcFhjgyjzVpdXPgkbbVGESyN1Vo1nnq2OJd5cALzn1nUm3Z7bBd6ZVTjmTKDUnIPRuGI4OJcOIMp-VelTi0PyF9mZvJq7_qPgjy6H06if1VvjgZDMQ"]);

export const EXAMPLE_DOCUMENT = Object.freeze({
  title: "Harbor workshop",
  width: 612,
  height: 792,
  sealBox: Object.freeze({ x0: 48, y0: 548, x1: 252, y1: 752 }),
  signedText: "Sample document\nHarbor workshop\nBooking confirmation\nDate: 12 June 2027\nTime: 10:00 to 12:00\nPlace: Studio 2\nBooking: HARBOR-042\nPlease arrive ten minutes early.\nQRed sample seal\nFictional booking only.",
  original: Object.freeze({ url: originalUrl, date: "12 June 2027", seals: EXAMPLE_SEALS }),
  changed: Object.freeze({ url: changedUrl, date: "17 June 2027", seals: EXAMPLE_SEALS }),
});

// These fixed words describe the SVG illustration. No OCR is run, and the
// confidence values are comparison inputs, not a measured recognition score.
const originalWords = [
  {"text":"Sample","confidence":100,"lineId":"sample","bbox":{"x0":48,"y0":54.68,"x1":97.8,"y1":69.52}},
  {"text":"document","confidence":100,"lineId":"sample","bbox":{"x0":101.69,"y0":54.68,"x1":168.58,"y1":69.52}},
  {"text":"Harbor","confidence":100,"lineId":"title","bbox":{"x0":48,"y0":95.84,"x1":152.91,"y1":129.76}},
  {"text":"workshop","confidence":100,"lineId":"title","bbox":{"x0":161.8,"y0":95.84,"x1":312.92,"y1":129.76}},
  {"text":"Booking","confidence":100,"lineId":"subtitle","bbox":{"x0":48,"y0":141.4,"x1":120.29,"y1":162.6}},
  {"text":"confirmation","confidence":100,"lineId":"subtitle","bbox":{"x0":125.85,"y0":141.4,"x1":234.8,"y1":162.6}},
  {"text":"Date:","confidence":100,"lineId":"date","bbox":{"x0":48,"y0":252.4,"x1":95.81,"y1":273.6}},
  {"text":"12","confidence":100,"lineId":"date","bbox":{"x0":168,"y0":244.48,"x1":200.26,"y1":275.22}},
  {"text":"June","confidence":100,"lineId":"date","bbox":{"x0":208.32,"y0":244.48,"x1":276.01,"y1":275.22}},
  {"text":"2027","confidence":100,"lineId":"date","bbox":{"x0":284.07,"y0":244.48,"x1":348.59,"y1":275.22}},
  {"text":"Time:","confidence":100,"lineId":"time","bbox":{"x0":48,"y0":311.4,"x1":97.27,"y1":332.6}},
  {"text":"10:00","confidence":100,"lineId":"time","bbox":{"x0":168,"y0":309.64,"x1":223.05,"y1":332.96}},
  {"text":"to","confidence":100,"lineId":"time","bbox":{"x0":229.16,"y0":309.64,"x1":247.51,"y1":332.96}},
  {"text":"12:00","confidence":100,"lineId":"time","bbox":{"x0":253.63,"y0":309.64,"x1":308.68,"y1":332.96}},
  {"text":"Place:","confidence":100,"lineId":"place","bbox":{"x0":48,"y0":369.4,"x1":103.59,"y1":390.6}},
  {"text":"Studio","confidence":100,"lineId":"place","bbox":{"x0":168,"y0":367.64,"x1":230.38,"y1":390.96}},
  {"text":"2","confidence":100,"lineId":"place","bbox":{"x0":236.49,"y0":367.64,"x1":248.72,"y1":390.96}},
  {"text":"Booking:","confidence":100,"lineId":"booking","bbox":{"x0":48,"y0":427.4,"x1":125.84,"y1":448.6}},
  {"text":"HARBOR-042","confidence":100,"lineId":"booking","bbox":{"x0":168,"y0":425.64,"x1":306.16,"y1":448.96}},
  {"text":"Please","confidence":100,"lineId":"arrival","bbox":{"x0":48,"y0":480.04,"x1":99.98,"y1":498.06}},
  {"text":"arrive","confidence":100,"lineId":"arrival","bbox":{"x0":104.7,"y0":480.04,"x1":147.2,"y1":498.06}},
  {"text":"ten","confidence":100,"lineId":"arrival","bbox":{"x0":151.93,"y0":480.04,"x1":175.56,"y1":498.06}},
  {"text":"minutes","confidence":100,"lineId":"arrival","bbox":{"x0":180.28,"y0":480.04,"x1":239.8,"y1":498.06}},
  {"text":"early.","confidence":100,"lineId":"arrival","bbox":{"x0":244.52,"y0":480.04,"x1":284.82,"y1":498.06}},
  {"text":"QRed","confidence":100,"lineId":"seal-label","bbox":{"x0":280,"y0":599.16,"x1":328.01,"y1":618.24}},
  {"text":"sample","confidence":100,"lineId":"seal-label","bbox":{"x0":333.01,"y0":599.16,"x1":395.05,"y1":618.24}},
  {"text":"seal","confidence":100,"lineId":"seal-label","bbox":{"x0":400.05,"y0":599.16,"x1":435.09,"y1":618.24}},
  {"text":"Fictional","confidence":100,"lineId":"fiction","bbox":{"x0":280,"y0":630.8,"x1":335.86,"y1":646.7}},
  {"text":"booking","confidence":100,"lineId":"fiction","bbox":{"x0":340.03,"y0":630.8,"x1":392.58,"y1":646.7}},
  {"text":"only.","confidence":100,"lineId":"fiction","bbox":{"x0":396.75,"y0":630.8,"x1":427.32,"y1":646.7}}
];

export function getExampleWords(changed = false) {
  return originalWords.map(word => ({ ...word,
    text: changed && word.lineId === "date" && word.text === "12" ? "17" : word.text,
    bbox: { ...word.bbox },
  }));
}
