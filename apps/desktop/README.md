# SON KIZAK · Tauri 2.x

Bu dizin masaüstü yapılandırma taslağıdır. Rust kabuğu ve imzalama dosyaları dahil değildir.

1. [Tauri ön koşullarını](https://v2.tauri.app/start/prerequisites/) kurun. Depo kökünde `npm ci` çalıştırın.
2. Boş bir geçici dizinde `npx @tauri-apps/cli@2 init` ile bir kabuk oluşturun. Oluşan `src-tauri` içeriğini bu dizine kopyalarken mevcut `tauri.conf.json` dosyasını koruyun. `Cargo.toml` ile yapılandırma yan yana durmalı.
3. Depo kökünde `npm run dev -w apps/client` çalıştırın. İkinci terminalde `apps/desktop` içinden `npx @tauri-apps/cli@2 dev` çalıştırın.
4. Paket için depo kökünde `VITE_SERVER_URL=wss://oyun.example.org npm run build -w apps/client` çalıştırın. Örnek adresi gerçek Colyseus adresiyle değiştirin. Ardından bu dizinde `npx @tauri-apps/cli@2 build` çalıştırın.

[WebView yapılandırması](https://v2.tauri.app/reference/config/) 1280×720 açılır. 960×600 boyutunda C ile geçişi, sürüklemeyi, ok tuşlarını ve dokunmatik düğmesini kontrol edin.
