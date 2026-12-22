import { createLightTheme, type BrandVariants, type Theme } from "@fluentui/react-components";

// GDS-inspired blue brand ramp for the Fluent UI v9 admin experience.
const crownBrand: BrandVariants = {
  10: "#04162a",
  20: "#082a4d",
  30: "#0b3c6b",
  40: "#0f4e86",
  50: "#145a94",
  60: "#1762a1",
  70: "#1a69ac",
  80: "#1d70b8",
  90: "#3484c8",
  100: "#5099d4",
  110: "#72addf",
  120: "#94c1e8",
  130: "#b1d2ef",
  140: "#cae0f4",
  150: "#e4effa",
  160: "#ffffff",
};

export const adminTheme: Theme = {
  ...createLightTheme(crownBrand),
  fontFamilyBase: '"Segoe UI Variable", "Segoe UI", system-ui, -apple-system, sans-serif',
  borderRadiusMedium: "8px",
  borderRadiusLarge: "12px",
};
