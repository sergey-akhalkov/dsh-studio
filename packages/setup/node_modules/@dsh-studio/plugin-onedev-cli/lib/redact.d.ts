/** Remove known secret values and common credential shapes from diagnostic text. */
export declare function redactSecrets(text: string, secrets?: readonly string[]): string;
