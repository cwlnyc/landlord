import { inflateRawSync } from "node:zlib";
import { useInflate } from "./read-files.js";

/** Lets read-files.ts open .xlsx and .docx (they're zips). */
useInflate((raw, max) => inflateRawSync(raw, { maxOutputLength: max }));
