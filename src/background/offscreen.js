import browser from "webextension-polyfill";
import { parsePropfindXml } from "../common/webdavXml.js";

const OFFSCREEN_DOCUMENT_PATH = "offscreen/index.html";

let creatingOffscreenDocument = null;

const hasOffscreenDocument = async () => {
  if (typeof browser.runtime.getContexts !== "function") return false;

  const contexts = await browser.runtime.getContexts({
    contextTypes: ["OFFSCREEN_DOCUMENT"],
    documentUrls: [browser.runtime.getURL(OFFSCREEN_DOCUMENT_PATH)]
  });
  return Array.isArray(contexts) && contexts.length > 0;
};

/**
 * Reuse an existing offscreen document (for example the one created by export)
 * instead of attempting to create a second one.
 * @returns {Promise<boolean>} true when a document was created
 */
export const ensureOffscreenDocument = async () => {
  if (creatingOffscreenDocument) return creatingOffscreenDocument;

  creatingOffscreenDocument = (async () => {
    if (await hasOffscreenDocument()) return false;

    if (!browser.offscreen || typeof browser.offscreen.createDocument !== "function") {
      throw new Error("Offscreen documents are not supported in this context");
    }

    try {
      await browser.offscreen.createDocument({
        url: OFFSCREEN_DOCUMENT_PATH,
        reasons: ["BLOBS", "DOM_PARSER"],
        justification: "Create object URLs and parse WebDAV XML in a DOM context"
      });
      return true;
    } catch (error) {
      // Another caller may have won the race between the context check and
      // createDocument. Treat "already exists" as success.
      if (await hasOffscreenDocument()) return false;
      throw error;
    }
  })();

  try {
    return await creatingOffscreenDocument;
  } finally {
    creatingOffscreenDocument = null;
  }
};

const unwrapOffscreenResult = result => {
  if (Array.isArray(result)) return result;
  if (result && typeof result === "object" && typeof result.error === "string") {
    throw new Error(result.error);
  }
  throw new Error("Invalid offscreen XML parse response");
};

/**
 * Parse a WebDAV PROPFIND body in the current context.
 *
 * Firefox background pages have DOMParser; Chrome MV3 service workers do not,
 * so the raw XML text is sent to the offscreen document. Documents never cross
 * a context boundary — only plain JSON file records do.
 * @param {string} xmlText raw response body
 * @returns {Promise<Array<Object>>}
 */
export const parsePropfind = async xmlText => {
  if (typeof DOMParser !== "undefined") {
    return parsePropfindXml(xmlText);
  }

  await ensureOffscreenDocument();
  const result = await browser.runtime.sendMessage({
    message: "offscreen_parseXML",
    xmlText
  });
  return unwrapOffscreenResult(result);
};
