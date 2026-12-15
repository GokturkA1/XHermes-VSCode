export interface DeviceSummary {
  deviceId: string;
  deviceName: string;
  appVersion: string;
  platform: string;
  protocolVersion: string;
  capabilities: string[];
  connectedAt: string;
  lastSeenAt: string;
}

export interface SavedScript {
  id: string;
  name: string;
  code: string;
  type: 'pre' | 'post';
  updatedAt?: string;
}

export type LibraryLoadStage = 'early' | 'before_bundle' | 'after_bundle';
export type LibraryAbi = 'any' | 'arm64-v8a' | 'armeabi-v7a' | 'x86_64' | 'x86';

export interface DynamicLibrary {
  id: string;
  name: string;
  fileName: string;
  abi: LibraryAbi;
  loadStage: LibraryLoadStage;
  enabled: boolean;
  sizeBytes?: number;
  sha256?: string;
  sourcePath?: string;
  hermesExportHint?: string;
  bundleId?: string;
}

export interface ElfSymbolItem {
  name: string;
  type: string;
  bind?: string;
  address?: string;
  size?: number;
}

export interface BundleOptionSchema {
  key: string;
  label: string;
  type: 'boolean' | 'string' | 'number' | 'select';
  description?: string;
  choices?: string[];
  default?: boolean | string | number;
}

export interface InstalledBundle {
  id: string;
  manifestVersion?: number;
  name: string;
  version: string;
  author?: string;
  description?: string;
  targetPackage: string;
  enabled: boolean;
  installedAt?: number | string;
  preScript?: string;
  postScript?: string;
  libraries?: DynamicLibrary[];
  optionsSchema?: BundleOptionSchema[];
  options?: BundleOptionSchema[];
  optionValues?: Record<string, boolean | string | number>;
  settings?: Record<string, unknown>;
}

export interface FridaGadgetConfig {
  enabled: boolean;
  libraryId?: string;
  mode?: 'listen' | 'script' | 'connect';
  host?: string;
  port?: number;
  onLoad?: 'resume' | 'wait';
}

export interface PackageConfig {
  id: string;
  targetPackage: string;
  packageName?: string;
  enabled: boolean;
  preScriptId: string | null;
  postScriptId: string | null;
  preScriptEnabled: boolean;
  postScriptEnabled: boolean;
  blockOriginalBundle: boolean;
  injectWebView: boolean;
  enableWebViewDebugging: boolean;
  webViewUrl: string;
  hollowProcess: boolean;
  dynamicLibrariesEnabled?: boolean;
  dynamicLibraryIds?: string[];
  fridaGadget?: FridaGadgetConfig;
}

export interface ModuleStatus {
  moduleActive: boolean;
  activationMethod?: string;
  frameworkInfo?: string;
  appVersion?: string;
  deviceAbi?: string;
  daemonStandby?: boolean;
  daemonMode?: string;
  uptimeMs?: number;
  shizukuAvailable?: boolean;
  shizukuGranted?: boolean;
  shizukuMode?: string;
}

export interface InstalledAppInfo {
  packageName: string;
  appName: string;
  isReactNative?: boolean;
  isSystemApp?: boolean;
  versionName?: string;
}

export interface FridaStatus {
  installed: boolean;
  version?: string | null;
  abi?: string;
  libraryId?: string | null;
  fileName?: string | null;
  configuredPackages?: Array<{
    packageName: string;
    enabled: boolean;
    mode?: string;
    host?: string;
    port?: number;
  }>;
}

export interface LogEntry {
  deviceId?: string;
  timestamp?: string;
  level?: string;
  tag?: string;
  message?: string;
  raw?: string;
}

export type ConnectionState = 'disconnected' | 'connecting' | 'connected';
