/**
 * Which backend this build talks to.
 *
 * Mirrors the Android app's `environment` product flavours: the base URLs are the same
 * strings as BuildConfig.BASE_URL there, trailing slash included, so a path is appended
 * with a bare concatenation on both platforms.
 */

export type EnvironmentName = 'sandbox' | 'production';

export interface EnvironmentConfig {
  readonly name: EnvironmentName;
  /** Always ends with "/". */
  readonly baseUrl: string;
  /** Shown on the login screen so a tester can tell two identical-looking builds apart. */
  readonly label: string;
}

export const SANDBOX: EnvironmentConfig = {
  name: 'sandbox',
  baseUrl: 'https://sandbox.birrung.com.au/',
  label: 'Birrung Sandbox',
};

export const PRODUCTION: EnvironmentConfig = {
  name: 'production',
  baseUrl: 'https://birrung.com.au/',
  label: 'Birrung',
};

/**
 * The environment this build points at.
 *
 * Android selects this with a Gradle product flavour. There is no equivalent here yet, so
 * it is one edit before packaging. Staging (https://staging.birrung.com.au/) exists on
 * Android too and would be another entry if it is ever needed here.
 */
export const CURRENT: EnvironmentConfig = SANDBOX;

/**
 * What the sign-out dialog shows underneath the buttons, as the Android one does during the
 * testing phase. It must track manifest.toml's version and build-number by hand -- there is no
 * BuildConfig here, and nothing reads the manifest back at runtime.
 *
 * Set to '' to hide the line, which is what a production build should do.
 */
export const BUILD_LABEL = 'Version 0.1.0   \u2022   Build 1';
