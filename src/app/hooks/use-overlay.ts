// App's two slots (overlay.ts): the screen, and the dialog over it. overlay: the one on top.
import { useState } from 'react'

import type { Dialog, LeaveScreen, Overlay, Screen, SetDialog, SetScreen } from '../overlay.ts'

export function useOverlay() {
  const [screen, putScreen] = useState<Screen | null>(null)
  const [dialog, putDialog] = useState<Dialog | null>(null)
  const setScreen: SetScreen = (s) => (putDialog(null), putScreen(s))
  const leaveScreen: LeaveScreen = (when) => putScreen((s) => (s && when(s) ? null : s))
  const setDialog: SetDialog = putDialog
  const overlay: Overlay | null = dialog ?? screen
  return { screen, dialog, overlay, setScreen, leaveScreen, setDialog }
}
