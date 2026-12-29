import 'package:deneige_auto/core/widgets/grouped_list.dart';
import 'package:deneige_auto/l10n/app_localizations.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:intl/date_symbol_data_local.dart';

void main() {
  setUpAll(() => initializeDateFormatting('fr_CA'));

  Future<BuildContext> pumpContext(WidgetTester tester) async {
    late BuildContext ctx;
    await tester.pumpWidget(MaterialApp(
      locale: const Locale('fr'),
      localizationsDelegates: AppLocalizations.localizationsDelegates,
      supportedLocales: AppLocalizations.supportedLocales,
      home: Builder(builder: (c) {
        ctx = c;
        return const SizedBox();
      }),
    ));
    return ctx;
  }

  testWidgets('groupByPeriod range par jour, semaine puis mois',
      (tester) async {
    final context = await pumpContext(tester);
    final now = DateTime(2026, 12, 29, 15);
    final dates = [
      DateTime(2026, 11, 3), // novembre
      DateTime(2026, 12, 29, 8), // aujourd'hui
      DateTime(2026, 12, 28, 22), // hier
      DateTime(2026, 12, 24), // 7 derniers jours
      DateTime(2026, 12, 10), // decembre
      DateTime(2026, 12, 29, 12), // aujourd'hui
    ];

    final groups = groupByPeriod<DateTime>(context, dates, (d) => d, now: now);

    expect(groups.map((g) => g.label).toList(), [
      "Aujourd'hui",
      'Hier',
      '7 derniers jours',
      'Décembre 2026',
      'Novembre 2026',
    ]);
    // Du plus recent au plus ancien dans un groupe
    expect(groups.first.items,
        [DateTime(2026, 12, 29, 12), DateTime(2026, 12, 29, 8)]);
  });

  testWidgets('CollapsibleSection masque son contenu une fois replie',
      (tester) async {
    var expanded = true;
    await tester.pumpWidget(MaterialApp(
      home: Scaffold(
        body: StatefulBuilder(
          builder: (context, setState) => CollapsibleSection(
            title: 'Hier',
            count: 2,
            expanded: expanded,
            onToggle: () => setState(() => expanded = !expanded),
            child: const Text('contenu'),
          ),
        ),
      ),
    ));
    expect(find.text('contenu'), findsOneWidget);

    await tester.tap(find.text('Hier'));
    await tester.pumpAndSettle();
    expect(find.text('contenu'), findsNothing);
  });
}
