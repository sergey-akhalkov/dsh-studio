/** Values shared by the Host and Web Client halves of the OneDev CLI plugin. */
export declare const ONEDEV_TOKEN_PATH = "/plugins/dsh-studio-onedev-cli/token";
export declare const ONEDEV_TOKEN_KEY = "dsh-studio-onedev-cli/access-token";
/** A OneDev access token is non-empty and contains no whitespace or NUL. */
export declare function isValidTodAccessToken(value: string): boolean;
