; What the installer does beside Tauri's own steps. An update that stops halfway (a full disk, a program that holds the
; file, an app that will not end) leaves the app that was there, whole, and starts it again: the app has ended itself to
; let the installer in, and a silent installer has no window that could say anything. The app says it then (updates.rs).

; Without this a silent installer passes over a file it cannot write, and calls that a success.
AllowSkipFiles off

Var Program
Var PutAside

!macro NSIS_HOOK_PREINSTALL
  StrCpy $Program "$INSTDIR\${MAINBINARYNAME}.exe"
  ; Tauri does this right after; the program can be put aside only once it has ended.
  !insertmacro CheckIfAppIsRunning "$Program" "${PRODUCTNAME}"
  Delete "$Program.old"
  ClearErrors
  Rename "$Program" "$Program.old"
  ${IfNot} ${Errors}
    StrCpy $PutAside 1
  ${EndIf}
!macroend

!macro NSIS_HOOK_POSTINSTALL
  Delete "$Program.old"
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  Delete "$INSTDIR\${MAINBINARYNAME}.exe.old"
!macroend

Function .onInstFailed
  ${If} $PutAside = 1
    ; A virus scanner may hold what is new for a moment.
    ${ForEach} $R0 1 10 + 1
      Delete "$Program"
      ClearErrors
      Rename "$Program.old" "$Program"
      ${IfNot} ${Errors}
        ${Break}
      ${EndIf}
      Sleep 500
    ${Next}
  ${EndIf}
  ; Only where the updater asks for a start, with the words it had (.onInstSuccess does the same).
  ${If} $Program != ""
    ${GetOptions} $CMDLINE "/R" $R0
    ${IfNot} ${Errors}
      ${GetOptions} $CMDLINE "/ARGS" $R0
      Exec '"$Program" $R0'
    ${EndIf}
  ${EndIf}
FunctionEnd
