// "Telefon proqramı": the Android app for everybody who has a login: how to put it on the phone.
import { esc, settings } from '../ui.js';
import { icon } from '../icons.js';
import { qrSvg } from '../qr.js';

export function appPage(el) {
  const file = '/app/nrs.apk';
  el.innerHTML = `
    <div class="page">
      <header class="page-head"><div><h1>Telefon proqramı</h1><p class="sub">Android telefonlar üçün: administrator, resepşn, ofisiant və xadiməyə</p></div></header>
      <section class="card narrow">
        <p>Proqram açıq olmayanda da telefon səslə xəbər verir: xadiməyə təmizlənəcək otaq, ofisianta sifarişin qəbul edilməsi, resepşnə yeni sifariş barədə.</p>
        <div class="qr-box">${qrSvg(location.origin + file)}</div>
        <ol class="steps">
          <li>Telefonun kamerası ilə bu kodu oxudun, və ya telefonda bu səhifəni açıb düyməyə basın.</li>
          <li>Yüklənən faylı açın. Telefon "naməlum mənbə" barədə soruşsa, brauzerə icazə verin.</li>
          <li>${esc(settings.hotel_name)} proqramını açın, öz adınız və şifrənizlə bir dəfə daxil olun.</li>
          <li>Bildirişlərə icazə verin.</li>
        </ol>
        <div class="btn-row"><a class="btn primary" href="${file}" download>${icon('download')} Proqramı yüklə</a></div>
        <p class="hint">Bildiriş gec gəlirsə: telefonun Ayarlar → Tətbiqlər → ${esc(settings.hotel_name)} → Batareya bölməsində "Məhdudiyyətsiz" seçin, Xiaomi və Redmi-də "Avtomatik başlama"nı da açın.</p>
        <p class="hint">iPhone üçün belə proqram yoxdur: Safari-də saytı açıb "Əsas ekrana əlavə et" edin.</p>
      </section>
    </div>`;
}
