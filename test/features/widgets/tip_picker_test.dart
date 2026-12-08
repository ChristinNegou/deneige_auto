import 'package:deneige_auto/features/widgets/tip_picker.dart';
import 'package:deneige_auto/l10n/app_localizations.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  group('parseTip', () {
    test('lit la virgule et le point', () {
      expect(parseTip('2,50'), 2.5);
      expect(parseTip('2.5'), 2.5);
      expect(parseTip(' 10 '), 10);
    });

    test('vide ou illisible donne null', () {
      expect(parseTip(''), isNull);
      expect(parseTip('  '), isNull);
      expect(parseTip('2,5,0'), isNull);
    });
  });

  group('TipPicker', () {
    late double? amount;
    late bool valid;

    Future<void> pump(WidgetTester tester, {String lang = 'fr'}) async {
      amount = null;
      valid = true;
      await tester.pumpWidget(MaterialApp(
        localizationsDelegates: AppLocalizations.localizationsDelegates,
        supportedLocales: AppLocalizations.supportedLocales,
        locale: Locale(lang),
        home: Scaffold(
          body: TipPicker(onChanged: (a, v) {
            amount = a;
            valid = v;
          }),
        ),
      ));
    }

    Future<void> typeCustom(WidgetTester tester, String text) async {
      await tester.enterText(find.byKey(const Key('tip_custom_field')), text);
      await tester.pump();
    }

    testWidgets('un montant proposé est envoyé tel quel', (tester) async {
      await pump(tester);
      // Format fr_CA : espace insecable avant le symbole
      await tester.tap(find.text('5\u00A0\$'));
      expect(amount, 5);
      expect(valid, isTrue);
    });

    testWidgets('montant libre avec virgule, puis effacé : plus de pourboire',
        (tester) async {
      await pump(tester);
      await tester.tap(find.byIcon(Icons.edit));
      await tester.pump();

      await typeCustom(tester, '2,50');
      expect(amount, 2.5);
      expect(valid, isTrue);

      await typeCustom(tester, '');
      expect(amount, isNull);
      expect(valid, isTrue);
    });

    testWidgets('hors des limites du serveur : refusé avec un message',
        (tester) async {
      await pump(tester);
      await tester.tap(find.byIcon(Icons.edit));
      await tester.pump();

      await typeCustom(tester, '0,50');
      expect(valid, isFalse);
      expect(amount, isNull);
      expect(find.textContaining('entre 1\u00A0\$ et 500\u00A0\$'),
          findsOneWidget);

      await typeCustom(tester, '600');
      expect(valid, isFalse);
    });

    testWidgets('traduit en anglais', (tester) async {
      await pump(tester, lang: 'en');
      expect(find.text('Add a tip?'), findsOneWidget);
      expect(find.text('\$5'), findsOneWidget);
    });
  });
}
