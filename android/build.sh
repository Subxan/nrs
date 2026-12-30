#!/usr/bin/env bash
# Makes the Android app: android/build.sh → public/app/nrs.apk. Needs the Android SDK and a JDK, nothing else.
# SITE and OUT may be given for a trial build: SITE=http://10.0.2.2:3100 OUT=trial.apk android/build.sh
# The signing key is data/android/nrs.jks (never in the repository). KEEP A COPY OF THAT FOLDER: a phone takes an update
# only when it is signed with the same key.
set -euo pipefail
cd "$(dirname "$0")"
VERSION=2
SITE=${SITE:-https://nrs.dimirror.uk}
OUT=$(realpath -m "${OUT:-../public/app/nrs.apk}")
SDK=${ANDROID_HOME:-$LOCALAPPDATA/Android/Sdk}
TOOLS=$(ls -d "$SDK"/build-tools/* | sort -V | tail -1)
JAR=$(ls "$SDK"/platforms/*/android.jar | sort -V | tail -1)
KEYS=../data/android
run() { if [ -f "$TOOLS/$1.bat" ]; then local t=$1; shift; "$TOOLS/$t.bat" "$@"; else "$TOOLS/$1" "${@:2}"; fi; }

mkdir -p "$KEYS" "$(dirname "$OUT")"
if [ ! -f "$KEYS/nrs.jks" ]; then
  head -c 24 /dev/urandom | base64 | tr -dc 'A-Za-z0-9' > "$KEYS/password.txt"
  keytool -genkeypair -keystore "$KEYS/nrs.jks" -storepass:file "$KEYS/password.txt" -alias nrs -keyalg RSA -keysize 3072 -validity 12000 -dname "CN=NRS Hotel"
fi
rm -rf build && mkdir -p build/res build/gen build/classes build/dex
cp -r res/. build/res/
clear=false; case "$SITE" in http://*) clear=true;; esac
printf '<resources><string name="site" translatable="false">%s</string><bool name="cleartext">%s</bool></resources>' "$SITE" "$clear" > build/res/values/site.xml
"$TOOLS/aapt2" compile --dir build/res -o build/res.zip
"$TOOLS/aapt2" link build/res.zip -I "$JAR" --manifest AndroidManifest.xml --java build/gen -o build/raw.apk \
  --min-sdk-version 24 --target-sdk-version 34 --version-code $VERSION --version-name $VERSION
javac -encoding UTF-8 -Xlint:-options -nowarn -source 11 -target 11 -classpath "$JAR" -d build/classes $(find src build/gen -name '*.java')
run d8 --release --min-api 24 --lib "$JAR" --output build/dex $(find build/classes -name '*.class')
(cd build/dex && jar uf ../raw.apk classes.dex)
"$TOOLS/zipalign" -f -p 4 build/raw.apk build/aligned.apk
run apksigner sign --ks "$KEYS/nrs.jks" --ks-pass "file:$KEYS/password.txt" --out "$OUT" build/aligned.apk
rm -f "$OUT.idsig"; rm -rf build
run apksigner verify --verbose "$OUT" | head -4
ls -l "$OUT"
