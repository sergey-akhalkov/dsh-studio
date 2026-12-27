import type { NativeLocator, NativeWindow } from './contracts.js';
export declare class WindowsNativeLocator implements NativeLocator {
    #private;
    listWindows(): Promise<NativeWindow[]>;
}
