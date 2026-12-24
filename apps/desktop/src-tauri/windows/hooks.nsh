; What the installer does beside Tauri's own steps. An update that stops halfway (a full disk, a program that holds the
; file, an app that will not end) leaves the app that was there, whole, and starts it again: the app has ended itself to
; let the installer in, and a silent installer has no window that could say anything. The app says it then (updates.rs).
;
; While an install runs, the program that was there is <program>.old. So one that is there at the start is of an install
; that never came to its end (a power cut): it is the whole one, whatever stands under the program's own name.

; Without this a silent installer passes over a file it cannot write, and calls that a success.
AllowSkipFiles off

Var Program

; A virus scanner may hold a file for a moment.
!macro MoveOver from to
  ${ForEach} $R9 1 10 + 1
    Delete "${to}"
    ClearErrors
    Rename "${from}" "${to}"
    ${IfNot} ${Errors}
      ${Break}
    ${EndIf}
    Sleep 500
  ${Next}
!macroend

!macro NSIS_HOOK_PREINSTALL
  StrCpy $Program "$INSTDIR\${MAINBINARYNAME}.exe"
  ; Tauri does this right after; the program can be put aside only once it has ended.
  !insertmacro CheckIfAppIsRunning "$Program" "${PRODUCTNAME}"
  Delete "$Program.done"
  ${If} ${FileExists} "$Program.old"
    !insertmacro CheckIfAppIsRunning "$Program.old" "${PRODUCTNAME}"
    !insertmacro MoveOver "$Program.old" "$Program"
    ${If} ${FileExists} "$Program.old"
      Abort
    ${EndIf}
  ${EndIf}
  ${If} ${FileExists} "$Program"
    !insertmacro MoveOver "$Program" "$Program.old"
    ; Never over the only one there is.
    ${If} ${FileExists} "$Program"
      Abort
    ${EndIf}
  ${EndIf}
!macroend

!macro NSIS_HOOK_POSTINSTALL
  ClearErrors
  Delete "$Program.old"
  ${If} ${Errors}
    ; Held by something: under this name it is known to be done with.
    Rename "$Program.old" "$Program.done"
  ${EndIf}
  ; "Open at login" turned on while the app ran as .old names that file, which is gone now.
  ReadRegStr $R0 HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "${PRODUCTNAME}"
  ${WordReplace} $R0 "${MAINBINARYNAME}.exe.old" "${MAINBINARYNAME}.exe" "+" $R1
  ${If} $R1 != $R0
    WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "${PRODUCTNAME}" $R1
  ${EndIf}
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  Delete "$INSTDIR\${MAINBINARYNAME}.exe.old"
  Delete "$INSTDIR\${MAINBINARYNAME}.exe.done"
!macroend

Function .onInstFailed
  ${If} $Program == ""
    Return
  ${EndIf}
  ${If} ${FileExists} "$Program.old"
    !insertmacro MoveOver "$Program.old" "$Program"
  ${EndIf}
  ; What is new stays held: the whole one runs under the name it has, and the next install puts it back.
  ${If} ${FileExists} "$Program.old"
    StrCpy $Program "$Program.old"
  ${EndIf}
  ; Only where the updater asks for a start, with the words it had (.onInstSuccess does the same).
  ${GetOptions} $CMDLINE "/R" $R0
  ${IfNot} ${Errors}
    ${GetOptions} $CMDLINE "/ARGS" $R0
    Exec '"$Program" $R0'
  ${EndIf}
FunctionEnd
