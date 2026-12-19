; Установщик программы HR Assistant (WinUI 3) для одного пользователя, без прав администратора.
;
; Совместим с установками прежней версии на Tauri: та же папка (%LOCALAPPDATA%\HR Assistant), те же ключи
; реестра, ярлыки и имя программы, поэтому установка поверх обновляет её, а не ставит вторую копию.
; Ключи командной строки (их передаёт программа при обновлении):
;   /S       — без окон;
;   /UPDATE  — обновление (ярлыки не создаются заново, если их удалили);
;   /R       — запустить программу после установки без окон.
;
; Сборка: makensis /DVERSION=1.2.3 /DSOURCE=<папка программы> /DOUTFILE=<setup.exe> hr-assistant.nsi
; Папка программы — dotnet publish вместе с ui\ и engine\.

Unicode true
ManifestDPIAware true
SetCompressor /SOLID lzma
RequestExecutionLevel user

!ifndef VERSION
  !error "Нужен /DVERSION=…"
!endif
!ifndef SOURCE
  !error "Нужен /DSOURCE=…"
!endif
!ifndef OUTFILE
  !define OUTFILE "HR-Assistant_${VERSION}_windows_x86_64-setup.exe"
!endif
!ifndef VIVERSION
  !define VIVERSION "0.0.0.0"
!endif

!define PRODUCTNAME "HR Assistant"
!define MANUFACTURER "HR Assistant"
!define MAINBINARY "hr-assistant.exe"
!define ENGINEBINARY "hra-engine.exe"
!define UNINSTKEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\${PRODUCTNAME}"
!define MANUPRODUCTKEY "Software\${MANUFACTURER}\${PRODUCTNAME}"
!define BUNDLEID "dev.xop1tt.hr-assistant"

; Подпись деинсталлятора (если настроена подпись релиза): /DSIGN="команда с %1".
!ifdef SIGN
  !uninstfinalize '${SIGN}'
!endif

Name "${PRODUCTNAME}"
OutFile "${OUTFILE}"
InstallDir "$LOCALAPPDATA\${PRODUCTNAME}"
InstallDirRegKey HKCU "${MANUPRODUCTKEY}" ""
BrandingText "${PRODUCTNAME} ${VERSION}"

VIProductVersion "${VIVERSION}"
VIAddVersionKey /LANG=0 "ProductName" "${PRODUCTNAME}"
VIAddVersionKey /LANG=0 "FileDescription" "Установщик ${PRODUCTNAME}"
VIAddVersionKey /LANG=0 "FileVersion" "${VERSION}"
VIAddVersionKey /LANG=0 "ProductVersion" "${VERSION}"
VIAddVersionKey /LANG=0 "CompanyName" "${MANUFACTURER}"
VIAddVersionKey /LANG=0 "LegalCopyright" "AGPL-3.0-only"

!include "MUI2.nsh"
!include "LogicLib.nsh"
!include "FileFunc.nsh"
!include "x64.nsh"

!define MUI_ICON "${SOURCE}\Assets\icon.ico"
!define MUI_UNICON "${SOURCE}\Assets\icon.ico"
!define MUI_ABORTWARNING
!define MUI_FINISHPAGE_RUN "$INSTDIR\${MAINBINARY}"
!define MUI_FINISHPAGE_RUN_TEXT "Запустить ${PRODUCTNAME}"

!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES

!insertmacro MUI_LANGUAGE "Russian"
!insertmacro MUI_LANGUAGE "English"

Var UpdateMode

; Закрыть запущенную программу и её движок: иначе их файлы не заменить.
!macro StopApp UN
Function ${UN}StopApp
  nsExec::ExecToStack 'cmd /c tasklist /FI "IMAGENAME eq ${MAINBINARY}" /NH | find /I "${MAINBINARY}"'
  Pop $0
  Pop $1
  ${If} $0 == 0
    ${IfNot} ${Silent}
      MessageBox MB_OKCANCEL|MB_ICONINFORMATION "${PRODUCTNAME} запущена. Закрыть её, чтобы продолжить?" IDOK +2
      Abort
    ${EndIf}
    nsExec::Exec 'taskkill /F /IM ${MAINBINARY}'
    Pop $0
  ${EndIf}
  nsExec::Exec 'taskkill /F /IM ${ENGINEBINARY}'
  Pop $0
  Sleep 800
FunctionEnd
!macroend
!insertmacro StopApp ""
!insertmacro StopApp "un."

; Удалить файлы прежней версии. Папку целиком — только если это папка программы.
!macro CleanInstallDir
  ${If} ${FileExists} "$INSTDIR\${MAINBINARY}"
    ${GetFileName} "$INSTDIR" $0
    ${If} $0 == "${PRODUCTNAME}"
      RMDir /r "$INSTDIR"
    ${Else}
      RMDir /r "$INSTDIR\engine"
      RMDir /r "$INSTDIR\ui"
      Delete "$INSTDIR\${MAINBINARY}"
    ${EndIf}
  ${EndIf}
!macroend

Function .onInit
  ${IfNot} ${RunningX64}
    MessageBox MB_ICONSTOP "${PRODUCTNAME} работает только в 64-разрядной Windows."
    Abort
  ${EndIf}
  ${GetParameters} $R0
  ClearErrors
  ${GetOptions} $R0 "/UPDATE" $1
  ${IfNot} ${Errors}
    StrCpy $UpdateMode 1
  ${Else}
    StrCpy $UpdateMode 0
  ${EndIf}
FunctionEnd

Section "Install"
  SetShellVarContext current
  Call StopApp
  !insertmacro CleanInstallDir
  SetOutPath "$INSTDIR"
  File /r "${SOURCE}\*.*"
  WriteUninstaller "$INSTDIR\uninstall.exe"

  WriteRegStr HKCU "${MANUPRODUCTKEY}" "" "$INSTDIR"
  WriteRegStr HKCU "${UNINSTKEY}" "DisplayName" "${PRODUCTNAME}"
  WriteRegStr HKCU "${UNINSTKEY}" "DisplayIcon" "$\"$INSTDIR\${MAINBINARY}$\""
  WriteRegStr HKCU "${UNINSTKEY}" "DisplayVersion" "${VERSION}"
  WriteRegStr HKCU "${UNINSTKEY}" "Publisher" "${MANUFACTURER}"
  WriteRegStr HKCU "${UNINSTKEY}" "InstallLocation" "$\"$INSTDIR$\""
  WriteRegStr HKCU "${UNINSTKEY}" "UninstallString" "$\"$INSTDIR\uninstall.exe$\""
  WriteRegStr HKCU "${UNINSTKEY}" "QuietUninstallString" "$\"$INSTDIR\uninstall.exe$\" /S"
  WriteRegStr HKCU "${UNINSTKEY}" "MainBinaryName" "${MAINBINARY}"
  WriteRegStr HKCU "${UNINSTKEY}" "URLInfoAbout" "https://github.com/xop1tt/HR-Assistant"
  WriteRegDWORD HKCU "${UNINSTKEY}" "NoModify" 1
  WriteRegDWORD HKCU "${UNINSTKEY}" "NoRepair" 1
  WriteRegDWORD HKCU "${UNINSTKEY}" "currentUser" 1
  ${GetSize} "$INSTDIR" "/S=0K" $0 $1 $2
  IntFmt $0 "0x%08X" $0
  WriteRegDWORD HKCU "${UNINSTKEY}" "EstimatedSize" "$0"

  ; Ярлыки — как у прежней версии (закреплённые на панели задач продолжают работать).
  ${If} $UpdateMode == 0
  ${OrIf} ${FileExists} "$SMPROGRAMS\${PRODUCTNAME}.lnk"
    CreateShortcut "$SMPROGRAMS\${PRODUCTNAME}.lnk" "$INSTDIR\${MAINBINARY}"
  ${EndIf}
  ${If} $UpdateMode == 0
  ${OrIf} ${FileExists} "$DESKTOP\${PRODUCTNAME}.lnk"
    CreateShortcut "$DESKTOP\${PRODUCTNAME}.lnk" "$INSTDIR\${MAINBINARY}"
  ${EndIf}
SectionEnd

Function .onInstSuccess
  ; /R: запустить программу после установки без окон (обновление «Установить сейчас»).
  ${If} ${Silent}
    ${GetParameters} $R0
    ClearErrors
    ${GetOptions} $R0 "/R" $1
    ${IfNot} ${Errors}
      Exec '"$INSTDIR\${MAINBINARY}"'
    ${EndIf}
  ${EndIf}
FunctionEnd

Section "Uninstall"
  SetShellVarContext current
  Call un.StopApp
  Delete "$SMPROGRAMS\${PRODUCTNAME}.lnk"
  Delete "$DESKTOP\${PRODUCTNAME}.lnk"
  ${GetFileName} "$INSTDIR" $0
  ${If} $0 == "${PRODUCTNAME}"
    RMDir /r "$INSTDIR"
  ${Else}
    RMDir /r "$INSTDIR\engine"
    RMDir /r "$INSTDIR\ui"
    Delete "$INSTDIR\${MAINBINARY}"
    Delete "$INSTDIR\uninstall.exe"
  ${EndIf}
  DeleteRegKey HKCU "${UNINSTKEY}"
  DeleteRegKey HKCU "${MANUPRODUCTKEY}"
  DeleteRegKey /ifempty HKCU "Software\${MANUFACTURER}"
  ; Данные (вакансии, резюме, настройки) остаются: их удаляют вручную из
  ; %LOCALAPPDATA%\${BUNDLEID} и %APPDATA%\${BUNDLEID}.
SectionEnd
