import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:url_launcher/url_launcher.dart';

import '../../../../core/theme/app_theme.dart';
import '../../../../l10n/app_localizations.dart';

/// Ouvre l'itineraire vers [lat],[lng] dans l'application de cartes choisie
/// par le deneigeur.
///
/// - Android : un lien `geo:` ; le systeme propose toutes les applications de
///   cartes installees (Google Maps, Waze, ...) ou ouvre celle choisie par
///   defaut.
/// - iOS : pas de choix systeme, on propose Plans et les applications
///   installees (Google Maps, Waze). Une seule disponible : ouverte directement.
///
/// En dernier recours, l'itineraire s'ouvre dans Google Maps sur le Web.
Future<void> openDirections(
  BuildContext context,
  double lat,
  double lng,
) async {
  final messenger = ScaffoldMessenger.of(context);
  final l10n = AppLocalizations.of(context)!;

  bool opened;
  if (defaultTargetPlatform == TargetPlatform.iOS) {
    opened = await _openOnIos(context, lat, lng);
  } else {
    opened = await _launch(Uri.parse('geo:$lat,$lng?q=$lat,$lng'));
  }
  if (opened) return;

  opened = await _launch(Uri.parse(
      'https://www.google.com/maps/dir/?api=1&destination=$lat,$lng'));
  if (!opened) {
    messenger.showSnackBar(
      SnackBar(
        content: Text(l10n.worker_directionsUnavailable),
        behavior: SnackBarBehavior.floating,
      ),
    );
  }
}

Future<bool> _launch(Uri uri) async {
  try {
    return await launchUrl(uri, mode: LaunchMode.externalApplication);
  } catch (_) {
    return false;
  }
}

class _MapApp {
  final String label;
  final IconData icon;
  final Uri uri;
  const _MapApp(this.label, this.icon, this.uri);
}

Future<bool> _openOnIos(BuildContext context, double lat, double lng) async {
  final l10n = AppLocalizations.of(context)!;
  final apps = <_MapApp>[
    _MapApp(l10n.worker_appleMaps, Icons.map_outlined,
        Uri.parse('https://maps.apple.com/?daddr=$lat,$lng&dirflg=d')),
  ];

  // Schemas declares dans Info.plist (LSApplicationQueriesSchemes).
  final google =
      Uri.parse('comgooglemaps://?daddr=$lat,$lng&directionsmode=driving');
  if (await _canLaunch(google)) {
    apps.add(_MapApp(l10n.worker_googleMaps, Icons.map_rounded, google));
  }
  final waze = Uri.parse('waze://?ll=$lat,$lng&navigate=yes');
  if (await _canLaunch(waze)) {
    apps.add(_MapApp(l10n.worker_waze, Icons.navigation_rounded, waze));
  }

  if (apps.length == 1) return _launch(apps.first.uri);
  if (!context.mounted) return false;

  final chosen = await showModalBottomSheet<_MapApp>(
    context: context,
    backgroundColor: AppTheme.surface,
    shape: const RoundedRectangleBorder(
      borderRadius: BorderRadius.vertical(top: Radius.circular(20)),
    ),
    builder: (sheetContext) => SafeArea(
      child: Padding(
        padding: const EdgeInsets.symmetric(vertical: 12),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Padding(
              padding: const EdgeInsets.fromLTRB(20, 4, 20, 8),
              child: Text(l10n.worker_directionsOpenWith,
                  style: AppTheme.headlineSmall),
            ),
            for (final app in apps)
              ListTile(
                leading: Icon(app.icon, color: AppTheme.textPrimary),
                title: Text(app.label, style: AppTheme.labelLarge),
                onTap: () => Navigator.pop(sheetContext, app),
              ),
          ],
        ),
      ),
    ),
  );
  // Fenetre fermee sans choix : rien a ouvrir, pas de repli Web.
  if (chosen == null) return true;
  return _launch(chosen.uri);
}

Future<bool> _canLaunch(Uri uri) async {
  try {
    return await canLaunchUrl(uri);
  } catch (_) {
    return false;
  }
}
