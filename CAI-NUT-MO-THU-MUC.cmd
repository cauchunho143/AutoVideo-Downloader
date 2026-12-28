@echo off
setlocal
rem Lets the "Mo thu muc chua video" button open one fixed folder in File Explorer.
rem Only for the current Windows user. To undo:
rem   reg delete "HKCU\Software\Classes\autovideo-folder" /f
set "KEY=HKCU\Software\Classes\autovideo-folder"
set "DIR=E:\Video TOOL WAN"
if exist "%DIR%\" goto install
echo Dan duong dan thu muc luu video (vi du D:\Video) roi bam Enter:
set "DIR="
set /p "DIR="
if not defined DIR goto missing
set "DIR=%DIR:"=%"
if not defined DIR goto missing
if "%DIR:~-1%"=="\" set "DIR=%DIR:~0,-1%"
if not exist "%DIR%\" goto missing
:install
reg add "%KEY%" /ve /d "URL:AutoVideo folder" /f >nul || goto failed
reg add "%KEY%" /v "URL Protocol" /d "" /f >nul || goto failed
reg add "%KEY%\shell\open\command" /ve /d "\"%SystemRoot%\explorer.exe\" \"%DIR%\"" /f >nul || goto failed
echo Da cai xong. Nut "Mo thu muc chua video" se mo "%DIR%".
pause
exit /b 0
:missing
echo Khong thay thu muc do. Hay chay lai va dan dung duong dan.
pause
exit /b 1
:failed
echo Cai khong thanh cong.
pause
exit /b 1
