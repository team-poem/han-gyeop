#!/bin/sh
# This launcher ships next to Han-gyeop.app in the macOS archive.
here=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd) || exit 1
setup="$here/Han-gyeop.app/Contents/Resources/scripts/setup_engine.py"
if [ ! -f "$setup" ]; then
  setup="/Applications/Han-gyeop.app/Contents/Resources/scripts/setup_engine.py"
fi
if [ ! -f "$setup" ]; then
  echo 'Han-gyeop.app을 응용 프로그램 폴더나 이 설정 파일 옆에 두고 다시 실행해 주세요.'
  exit 1
fi
for python in python3.13 /opt/homebrew/bin/python3.13 /usr/local/bin/python3.13 /Library/Frameworks/Python.framework/Versions/3.13/bin/python3.13; do
  if command -v "$python" >/dev/null 2>&1; then
    exec "$python" -X utf8 "$setup" "$@"
  fi
done
echo 'python.org에서 macOS용 Python 3.13을 설치하고 이 파일을 다시 열어 주세요.'
exit 1
