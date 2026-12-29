declare module '@deepseek-ai/dsh-client-ui-primitives/client' {
  import type { ComponentType } from 'react'

  interface IconProps {
    readonly className?: string
    readonly size?: number
  }
  export const IconFolderCloseRegular: ComponentType<IconProps>
  export const IconFolderOpenRegular: ComponentType<IconProps>
  export const IconTriangleRightFillRegular: ComponentType<IconProps>
  export const StateDot: ComponentType<{ readonly state: string }>
}
