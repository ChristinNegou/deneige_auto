// FICHIER EXEMPLE - Copiez vers api_keys.dart et remplissez les valeurs
// NE JAMAIS COMMITTER api_keys.dart !
//
// La CI copie ce fichier tel quel pour compiler et lancer les tests : il doit
// garder la même structure que api_keys.dart (mêmes noms), sans aucune clé.
// Les clés se passent avec --dart-define, par exemple :
// flutter run --dart-define=OPENWEATHER_API_KEY=xxx

class ApiKeys {
  // OpenWeatherMap
  static const String openWeatherMapApiKey =
      String.fromEnvironment('OPENWEATHER_API_KEY');

  // Stripe
  static const String stripePublishableKeyTest =
      String.fromEnvironment('STRIPE_PUBLISHABLE_KEY');
  static const String stripePublishableKeyLive =
      String.fromEnvironment('STRIPE_PUBLISHABLE_KEY_LIVE');

  // Google Maps
  static const String googleMapsApiKey =
      String.fromEnvironment('GOOGLE_MAPS_API_KEY');

  // Firebase
  static const String firebaseApiKey =
      String.fromEnvironment('FIREBASE_API_KEY');

  /// Vérifie si les clés critiques sont configurées
  static bool get isConfigured {
    return openWeatherMapApiKey.isNotEmpty &&
        stripePublishableKeyTest.isNotEmpty;
  }

  /// Liste des clés manquantes pour le debug
  static List<String> get missingKeys {
    final missing = <String>[];
    if (openWeatherMapApiKey.isEmpty) missing.add('OPENWEATHER_API_KEY');
    if (stripePublishableKeyTest.isEmpty) {
      missing.add('STRIPE_PUBLISHABLE_KEY');
    }
    if (googleMapsApiKey.isEmpty) missing.add('GOOGLE_MAPS_API_KEY');
    return missing;
  }
}
