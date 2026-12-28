/**
 * Which backend this build talks to, and which build it is.
 *
 * Mirrors the Android app's `environment` product flavours: the base URLs are the same
 * strings as BuildConfig.BASE_URL there, trailing slash included, so a path is appended
 * with a bare concatenation on both platforms, and SHOW_NET_STATS keeps the same meaning.
 *
 * Vega has no Gradle and no BuildConfig, so the choice is written into src/buildEnv.ts by
 * scripts/configure.mjs (`npm run env:sandbox` and friends) rather than selected by a flavour.
 */
import { BUILD_ENVIRONMENT, VERSION_CODE, VERSION_NAME } from './buildEnv.ts';

export type EnvironmentName = 'sandbox' | 'staging' | 'production';

export interface EnvironmentConfig {
  readonly name: EnvironmentName;
  /** Always ends with "/". */
  readonly baseUrl: string;
  /** The title this build carries on the device, matching the flavour's `appLabel`. */
  readonly label: string;
  /**
   * Whether to draw the speed readout beside the low-speed icon. BuildConfig.SHOW_NET_STATS:
   * a field-diagnostic aid, not something a customer should see on a shop wall, so it is on
   * in the two test environments and off in production.
   *
   * The low-speed icon ITSELF is a product feature and is not gated on this, on either
   * platform -- only the numbers beside it are.
   */
  readonly showNetStats: boolean;
}

export const PRODUCTION: EnvironmentConfig = {
  name: 'production',
  baseUrl: 'https://birrung.com.au/',
  label: 'Birrung',
  showNetStats: false,
};

export const STAGING: EnvironmentConfig = {
  name: 'staging',
  baseUrl: 'https://staging.birrung.com.au/',
  label: 'Birrung Staging',
  showNetStats: true,
};

export const SANDBOX: EnvironmentConfig = {
  name: 'sandbox',
  baseUrl: 'https://sandbox.birrung.com.au/',
  label: 'Birrung Sandbox',
  showNetStats: true,
};

const BY_NAME: Record<string, EnvironmentConfig> = {
  production: PRODUCTION,
  staging: STAGING,
  sandbox: SANDBOX,
};

/**
 * The environment this build points at.
 *
 * Falls back to sandbox rather than throwing: a screen that cannot name its backend is worse
 * than one pointed at the safe one, and the name is generated, so an unknown value here means
 * the generator was bypassed.
 */
export const CURRENT: EnvironmentConfig = BY_NAME[BUILD_ENVIRONMENT] ?? SANDBOX;

/**
 * What the sign-out dialog shows underneath the buttons.
 *
 * SignagePlayerActivity line for line:
 *   versionInfo.setText("Version " + pInfo.versionName + "   •   Build " + code);
 * where versionName/versionCode are the package's own. Here they come from manifest.toml by
 * way of scripts/configure.mjs, so the line cannot claim a version the package does not have.
 */
export const BUILD_LABEL = `Version ${VERSION_NAME}   •   Build ${VERSION_CODE}`;
