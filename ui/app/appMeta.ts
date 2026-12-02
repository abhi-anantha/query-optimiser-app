import manifest from "../../app.config.json";

export const APP_META = {
  name: manifest.app.name,
  description: manifest.app.description,
  version: manifest.app.version,
} as const;
