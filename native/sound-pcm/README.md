# Active Sound PCM Output 0.1.2 (`mgu-sound-pcm`)

[Active Sound](../../apps/active_sound/README.ko.md)가 헤드유닛 스피커로 소리를 낼 때 쓰는 도구입니다. MGU Store가 `/var/opt/mgu-sound-pcm/current/`에 설치합니다. Active Sound가 소리를 낼 때만 root가 아닌 일반 자식 프로세스로 실행하며, 서비스·열린 포트·설정이 없습니다.

- `mgu-gamestation-audio` 0.2.0(GPL-2.0-only, 이 폴더의 `LICENSE`)에서 파생했습니다.
  - stdin으로 받은 PCM(S16_LE, 스테레오, 48 kHz)을 헤드유닛의 `libasound.so.2`(실행할 때 불러옴)로 내보냅니다.
  - stdout에는 JSON 상태 줄을 씁니다.
  - EOF, SIGTERM, 또는 입력이 160 ms 동안 없으면 끝납니다.
  - ALSA 버퍼는 최대 120 ms(목표 64 ms)입니다.
  - `--probe <출력>`: 형식만 맞춰 보고 바로 닫습니다.
- `[plug:]smartx:<소스>_CF_48_STEREO` 형식만 받습니다.
  - 거부: `default`, `dmix`, `hw:`, `plughw:`
  - 이름에 다음이 들어가면 거부: CarPlay, Android Auto, 전화(HFP), 음성, 내비 안내, 경고음·차임·PDC, 라디오·튜너, 블루투스(A2DP), 긴급 호출, `OapGenericMedia`
- 이름에 "overlay"가 들어간 출력은 형식 접미사와 관계없이 받습니다(0.1.1부터, 예: `Media_Overlay_Converter_Source_CF_24_MONO`).
- 어떤 BMW 미디어 소스를 쓸지는 앱의 `hu_route.js`가 AudioManager로 정합니다.
  - 존재하고 사용 가능한 소스만 씁니다.
  - 앞 스피커가 비어 있을 때만 씁니다.
  - 끊는 연결은 앱이 직접 만들고 확인받은 것뿐입니다.

## 빌드

`./build.sh`는 빌드하는 PC의 gcc로 빌드합니다.

- `glibc217.S`가 `crt1.o`를 대신하고, `__libc_start_main`과 `dl*` 함수를 GLIBC_2.2.5 버전에 묶습니다. `symver.h`는 C 코드에서 같은 일을 합니다.
- 결과물이 GLIBC_2.17보다 새 버전을 요구하면 스크립트가 실패합니다.
- 로더는 헤드유닛의 `/lib/ld-linux-x86-64.so.2`로 지정합니다(`--dynamic-linker`). 헤드유닛에는 `/lib64`가 없습니다. 마지막에 `kit/renderd/tools/check_target.sh`로 확인합니다.
- 그래서 `/lib64`만 있는 PC에서는 바로 실행되지 않습니다(`required file not found`). PC에서 시험할 때는 `/lib64/ld-linux-x86-64.so.2 ./mgu-sound-pcm --probe …`처럼 로더를 앞에 붙입니다.

akakingj/myapp-id7로 가져올 때(0.1.0) 이 폴더의 소스로 다시 빌드해 보니, 원본 저장소의 `mgu-sound-pcm`과 바이트 단위까지 같았습니다(SHA-256 `356426d0…115d2`).

**0.1.1(이 저장소):** 소스 이름에 "overlay"가 들어간 SmartX 출력(BMW 앱 오버레이 채널 `OAPGenericOverlay`, 형식 `CF_TS_MEDIA_OVERLAY`)은 형식 접미사와 관계없이 받습니다. Active Sound 0.7.0의 오디오 조사가 자기 오버레이 연결이 확인된 동안에만 작은 테스트 톤을 쓰는 데 씁니다. 금지 이름 목록은 그대로입니다. 바이너리는 `build.sh`로 다시 빌드했습니다(SHA-256 `afe42727…`).

**0.1.2(이 저장소):** 0.1.0–0.1.1은 PC 기본값대로 `/lib64/ld-linux-x86-64.so.2`를 로더로 요구해서, 헤드유닛에서는 실행 자체가 안 됐습니다(Node의 `spawn`이 `ENOENT`). 원본 저장소의 바이너리도 같습니다. 0.1.2는 `/lib/ld-linux-x86-64.so.2`로 링크했습니다(SHA-256 `d2a84dbd…`). 소스는 0.1.1과 같습니다.

원본: [NamelsMissing/mgu-apps](https://github.com/NamelsMissing/mgu-apps) `native/sound-pcm` (53408fa).
