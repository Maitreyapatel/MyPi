/**
 * MyPi Cloud's address. Empty until the service has a public address: MyPi then never offers
 * sign-in on its own, and `mypi login URL` names the server. MYPI_CLOUD_URL overrides it.
 */
export const CLOUD_URL = '';
export const cloudUrl = (env: NodeJS.ProcessEnv = process.env): string =>
  (env.MYPI_CLOUD_URL ?? CLOUD_URL).replace(/\/+$/, '');
