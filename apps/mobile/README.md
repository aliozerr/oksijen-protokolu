# Son Kizak · Capacitor 6.x

Bu taslak web derlemesini Android ve iOS kabuklarına bağlar. Yerel projeler ve imzalama dosyaları dahil değildir.

1. Depo kökünde `npm ci` ve `VITE_SERVER_URL=wss://oyun.example.org npm run build -w apps/client` çalıştırın. Örnek adresi cihazın erişebildiği Colyseus adresiyle değiştirin.
2. Bu dizinde `npm init -y`, `npm install @capacitor/core@6 @capacitor/android@6 @capacitor/ios@6` ve `npm install -D @capacitor/cli@6 typescript` çalıştırın.
3. Hedefe göre `npx cap add android` veya `npx cap add ios` çalıştırın. Her web derlemesinden sonra bu dizinde `npx cap sync` çalıştırın.

## Yatay ekran

Cordova uyumluluk tercihi tek başına ekranı kilitlemez. [Capacitor 6 yön ayarlarını](https://capacitorjs.com/docs/v6/guides/screen-orientation) yerel projeyi oluşturduktan sonra uygulayın.

- Android için `android/app/src/main/AndroidManifest.xml` içinde ana activity etiketine `android:screenOrientation="sensorLandscape"` ekleyin.
- iOS için Xcode’da App hedefinin iPhone ve iPad yönlerinde yalnızca Landscape Left ve Landscape Right seçeneklerini açık bırakın. iPad için Requires Full Screen ayarını etkinleştirin.

`npx cap open android` veya `npx cap open ios` ile cihazda başlatın. İki yatay yönde güvenli alanları, aynı anda hareket ve bakışı, E/F basılı tutmayı ve arka plandan dönüşte oturum kurtarmayı sınayın.
