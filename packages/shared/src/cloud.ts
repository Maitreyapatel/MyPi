/**
 * MyPi Cloud's address. `mypi login` with no address signs in here, and the first start in a
 * terminal offers it once. Nothing is sent there until a person signs in.
 * MYPI_CLOUD_URL overrides it; set to nothing (`MYPI_CLOUD_URL=`), MyPi knows no cloud at all.
 */
export const CLOUD_URL = 'https://cloud.orqira.dev';
export const cloudUrl = (env: NodeJS.ProcessEnv = process.env): string =>
  (env.MYPI_CLOUD_URL ?? CLOUD_URL).replace(/\/+$/, '');
