export type ClientOnlyAttributeKind = "element" | "page";

export interface ClientOnlyAttributeDefinition {
  /** Attribute marker written in the template, for example lvt-x:photo-zoom. Names are case-insensitive. */
  name: string;
  /** Module path relative to the manifest, or a package name resolvable by esbuild. */
  module: string;
  /** Element handlers run per matching element; page handlers run once when their marker is present. */
  kind: ClientOnlyAttributeKind;
  /** Attributes that must be initialized before this one. */
  after?: string[];
}

export interface ClientOnlyAttributeManifest {
  /** Full-document or fragment template to scan, relative to rootDir. Defaults to templates/index.tmpl. */
  template?: string;
  /** Generated JavaScript file, relative to rootDir. Defaults to static/app.js. */
  output?: string;
  /** JavaScript comments placed before the generated strict-mode directive. */
  notice?: string;
  /** Runtime-handled names to leave out of the static bundle. */
  exclude?: string[];
  /** Generate an empty IIFE when the template contains no compile-time markers. */
  allowEmpty?: boolean;
  attributes: ClientOnlyAttributeDefinition[];
}

export interface GeneratedAttributeEntry {
  code: string;
  used: string[];
}

export interface CompileAttributesOptions {
  /** Project root for template and output paths. Defaults to process.cwd(). */
  rootDir?: string;
  /** Manifest path, absolute or relative to rootDir. Defaults to client/attributes.json. */
  manifestPath?: string;
  /** Fail instead of writing when output differs; equivalent LF and CRLF files are preserved. */
  check?: boolean;
  /** Overrides the manifest notice with JavaScript comments. The strict directive is always appended. */
  notice?: string;
  /** Allow a template with no compile-time markers to produce an empty IIFE. */
  allowEmpty?: boolean;
}

export interface CompileAttributesResult {
  changed: boolean;
  outputPath: string;
  used: string[];
}
