# Active Sound Phone Port 0.1.0 (`mgu-sound-net`)

[Active Sound](../../apps/active_sound/README.ko.md)의 휴대폰 페이지를 위한 root 도구입니다. 휴대폰이 차 Wi-Fi(`wlan_bridge`)로 Active Sound(TCP 18885)에 접속할 수 있도록 방화벽(nft)을 엽니다.

- 2.5초마다 `127.0.0.1:18885/.mgu-active-sound-health`를 확인합니다. **Active Sound가 대기 중일 때만** `ip filter input` 체인에 규칙 하나를 넣습니다: `iifname "wlan_bridge" tcp dport 18885 accept`.
- 규칙에는 `comment "mgu-sound-net"` 태그가 붙습니다.
  - 지우는 것은 이 태그가 붙은 규칙뿐입니다. 다른 도구(Phone Terminal 등)의 규칙은 건드리지 않습니다.
  - Active Sound가 멈추면 규칙을 지웁니다.
  - 서비스가 시작하거나 멈출 때도 남은 규칙을 지웁니다(`ExecStopPost`).
- 상태는 `127.0.0.1:18985/status`에서만 읽을 수 있습니다(JSON). 차 밖에서는 접근할 수 없습니다.
- 페이지 자체는 앱이 제공하며, QR 코드에 든 무작위 토큰이 없으면 거부합니다(`apps/active_sound/web-server.js`).

원본: [NamelsMissing/mgu-apps](https://github.com/NamelsMissing/mgu-apps) `native/sound-net` (53408fa), GPL-3.0(이 폴더의 `LICENSE`).
