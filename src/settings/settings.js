import browser from "webextension-polyfill";
import log from "loglevel";
import defaultSettings from "./defaultSettings";
import { migrateSettingsObject } from "../common/settingsMigration.js";
import { redactSettingValue, sanitizeSettingsForExport } from "../common/settingsPrivacy.js";
import { createSettingsSync, SETTINGS_META_KEY } from "../common/settingsSync.js";

const logDir = "settings/settings";

const settingsSync = createSettingsSync({
  persist: settings => browser.storage.local.set({ Settings: settings })
});

export const initSettings = async () => {
  const response = await browser.storage.local.get("Settings");
  const storedSettings = response.Settings || {};
  const migratedSettings = migrateSettingsObject(storedSettings);
  let shouldSave = JSON.stringify(migratedSettings) !== JSON.stringify(storedSettings);

  const pushSettings = element => {
    if (element.id == undefined || element.default == undefined) return;
    if (migratedSettings[element.id] == undefined) {
      migratedSettings[element.id] = element.default;
      shouldSave = true;
    }
  };

  const fetchDefaultSettings = () => {
    defaultSettings.forEach(category => {
      category.elements.forEach(optionElement => {
        pushSettings(optionElement);
        if (optionElement.childElements) {
          optionElement.childElements.forEach(childElement => {
            pushSettings(childElement);
          });
        }
      });
    });
  };

  fetchDefaultSettings();
  // The persisted metadata stays in `migratedSettings` so it is written back
  // with the next snapshot; `load()` extracts it and hides it from settings.
  settingsSync.load(migratedSettings);
  if (shouldSave) await settingsSync.save();
};

export const setSettings = async (id, value) => {
  log.info(logDir, "setSettings()", id, redactSettingValue(id, value));
  await settingsSync.set(id, value);
};

/**
 * Atomically read-modify-write one setting inside the serialized write queue.
 * @param {string} id
 * @param {(currentValue: any) => any | Promise<any>} updater
 * @returns {Promise<any>} the persisted value
 */
export const updateSettings = async (id, updater) => {
  log.info(logDir, "updateSettings()", id);
  return settingsSync.update(id, updater);
};

export const getSettings = id => {
  return settingsSync.get(id);
};

/**
 * Remove legacy settings keys after a one-time migration has persisted their
 * replacement. Writes are serialized with every other settings write.
 * @param {string[]} ids
 */
export const removeSettings = async ids => {
  log.info(logDir, "removeSettings()", ids);
  await settingsSync.remove(ids);
};

export const resetAllSettings = async () => {
  log.info(logDir, "resetAllSettings()");
  await settingsSync.replace({});
  await initSettings();
};

export const handleSettingsChange = (changes, area) => {
  if (Object.keys(changes).includes("Settings")) {
    settingsSync.applyChange(changes.Settings.newValue);
  }
};

export const exportSettings = async () => {
  const settingsIds = getSettingsIds().filter(id => id !== SETTINGS_META_KEY);

  let settingsObj = {};
  for (const id of settingsIds) {
    settingsObj[id] = getSettings(id);
  }
  settingsObj = sanitizeSettingsForExport(settingsObj);

  const downloadUrl = URL.createObjectURL(
    new Blob([JSON.stringify(settingsObj, null, "  ")], {
      type: "application/json"
    })
  );

  await browser.downloads.download({
    url: downloadUrl,
    filename: `TabSessionManager_Settings.json`,
    saveAs: true
  });
};

export const importSettings = async e => {
  const reader = new FileReader();

  reader.onload = async () => {
    const importedSettings = JSON.parse(reader.result);
    const settingsIds = getSettingsIds();

    for (const id of settingsIds) {
      if (importedSettings[id] !== undefined) await setSettings(id, importedSettings[id]);
    }

    location.reload(true);
  };

  const file = e.target.files[0];
  reader.readAsText(file);
};

const getSettingsIds = () => {
  let settingsIds = [];
  defaultSettings.forEach(category => {
    category.elements.forEach(optionElement => {
      if (optionElement.id && optionElement.default !== undefined)
        settingsIds.push(optionElement.id);
      if (optionElement.childElements) {
        optionElement.childElements.forEach(childElement => {
          if (childElement.id && childElement.default !== undefined)
            settingsIds.push(childElement.id);
        });
      }
    });
  });
  return settingsIds;
};
