// 広告の設定（ID や表示する画面はここだけで管理する）
//   mode: 'off'        … 広告を出さない
//         'test'       … Google のテスト広告（開発中は必ずこれ）
//         'production' … 本番の広告（ストア公開の直前に切り替える。android/app/src/main/res/values/strings.xml の
//                        admob_app_id も本番のアプリ ID に変えること）
// Web 版（AdSense）とアプリ版（AdMob）は別々に設定する。Web 版は審査に通るまで enabled: false のまま。

export const ADS = {
  /** アプリ版（Android / iPhone）の AdMob */
  native: {
    mode: 'production',
    /** 広告を出す画面（URL の先頭: '#/' のホームは 'home'） */
    screens: ['home'],
    /** バナーの広告ユニット ID */
    bannerId: {
      // Google のデモ用広告ユニット（いつもテスト広告が返る）
      test: { android: 'ca-app-pub-3940256099942544/6300978111', ios: 'ca-app-pub-3940256099942544/2934735716' },
      // 本番（AdMob で広告ユニットを作ったら入れる）
      production: { android: 'ca-app-pub-7886878405426918/9207183743', ios: 'ca-app-pub-7886878405426918/9959274042' },
    },
  },
  /** Web 版の AdSense（審査に通ったら client・slot を入れて enabled: true） */
  web: {
    enabled: false,
    client: '', // 例: 'ca-pub-0000000000000000'
    slot: '',
    screens: ['home'],
  },
};
