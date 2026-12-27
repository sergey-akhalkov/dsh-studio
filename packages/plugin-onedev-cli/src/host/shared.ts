/** Values shared by the Host and Web Client halves of the OneDev CLI plugin. */

export const ONEDEV_TOKEN_PATH = '/plugins/dsh-studio-onedev-cli/token'
export const ONEDEV_TOKEN_KEY = 'dsh-studio-onedev-cli/access-token'

/** A OneDev access token is non-empty and contains no whitespace or NUL. */
export function isValidTodAccessToken(value: string): boolean {
  return value !== '' && !/[\s\0]/u.test(value)
}
