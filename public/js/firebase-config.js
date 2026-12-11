// Firebase proje ayarların.
// Firebase Console > Proje Ayarları > Genel > "Uygulamalarınız" > Web uygulaması > SDK yapılandırması
// buradaki değerleri doldur.
//
// NOT: Uygulamayı Firebase Hosting'de (xxx.web.app) yayınlıyorsan bu dosyayı boş
// bırakabilirsin; ayarlar otomatik olarak /__/firebase/init.json adresinden okunur.
// Android/iOS (Capacitor) paketi yaparken ise mutlaka doldurmalısın.
//
// Bu değerler gizli değildir; güvenliği firestore.rules sağlar.
export const firebaseConfig = {
  apiKey: "",
  authDomain: "",
  projectId: "",
  storageBucket: "",
  messagingSenderId: "",
  appId: "",
};

// Fiş / ekstre okuma için kullanılacak Gemini modeli (Firebase AI Logic).
// Firebase Console > AI Logic bölümünden etkinleştirilmesi gerekir.
export const AI_MODEL = "gemini-3.5-flash-lite";
