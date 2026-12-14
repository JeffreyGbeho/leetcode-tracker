import { test } from "node:test";
import assert from "node:assert/strict";
import ConfigurationService from "../scripts/services/configuration-service.js";

test("normalizes folder segregation modes and defaults to flat", () => {
  assert.equal(ConfigurationService.normalizeFolderSegregationMode("flat"), "flat");
  assert.equal(
    ConfigurationService.normalizeFolderSegregationMode("pattern"),
    "pattern"
  );
  assert.equal(
    ConfigurationService.normalizeFolderSegregationMode(" TOPIC "),
    "topic"
  );

  assert.equal(ConfigurationService.normalizeFolderSegregationMode(""), "flat");
  assert.equal(ConfigurationService.normalizeFolderSegregationMode(), "flat");
  assert.equal(
    ConfigurationService.normalizeFolderSegregationMode("by-language"),
    "flat"
  );
});

test("reads the folder segregation mode from Chrome storage", async (t) => {
  const key = ConfigurationService.FOLDER_SEGREGATION_KEY;
  const originalChrome = global.chrome;

  global.chrome = {
    storage: {
      local: {
        get(properties, callback) {
          assert.deepEqual(properties, [key]);
          callback({ [key]: "pattern" });
        },
      },
    },
  };

  t.after(() => {
    if (originalChrome === undefined) {
      delete global.chrome;
    } else {
      global.chrome = originalChrome;
    }
  });

  const service = new ConfigurationService();

  assert.equal(await service.getFolderSegregationMode(), "pattern");
});

test("falls back to flat when the stored mode is missing", async (t) => {
  const originalChrome = global.chrome;

  global.chrome = {
    storage: {
      local: {
        get(properties, callback) {
          callback({});
        },
      },
    },
  };

  t.after(() => {
    if (originalChrome === undefined) {
      delete global.chrome;
    } else {
      global.chrome = originalChrome;
    }
  });

  const service = new ConfigurationService();

  assert.equal(await service.getFolderSegregationMode(), "flat");
});
