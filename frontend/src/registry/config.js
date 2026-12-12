import pin from "./registry-public-pin.json" with { type: "json" };

export const registryConfig = {
  authority: "qred",
  minimumVersion: 1,
  anchors: [pin],
};
