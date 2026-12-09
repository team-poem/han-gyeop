!macro NSIS_HOOK_POSTINSTALL
  CreateShortcut "$SMPROGRAMS\한겹 엔진 설정.lnk" "$INSTDIR\setup-engine.cmd" "" "$INSTDIR\${MAINBINARYNAME}.exe"
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
  Delete "$SMPROGRAMS\한겹 엔진 설정.lnk"
!macroend
