/** The file for the script tag: it has all of the library, and connects the app of the page by itself. */
import { LiveTemplateClient } from "./livetemplate-client";

export * from "./livetemplate-client";

if (typeof window !== "undefined") LiveTemplateClient.autoInit();
