import type { CapacitorConfig } from "@capacitor/cli";

const config: CapacitorConfig = {
  appId: "com.oksijenprotokolu.sonkizak",
  appName: "Son Kizak",
  webDir: "../client/dist",
  // Cordova compatibility preference. Native orientation locks are in README.md.
  cordova: { preferences: { Orientation: "landscape" } },
};

export default config;
