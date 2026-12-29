import 'package:flutter/material.dart';
import 'package:intl/intl.dart';

import '../../l10n/app_localizations.dart';
import '../theme/app_theme.dart';

/// Un groupe d'elements d'une meme periode (Aujourd'hui, Hier, 7 derniers
/// jours, puis un groupe par mois).
class PeriodGroup<T> {
  /// Identifiant stable du groupe (garde l'etat ouvert/ferme).
  final String id;
  final String label;
  final List<T> items;

  const PeriodGroup(this.id, this.label, this.items);
}

/// Range [items] par periode, du plus recent au plus ancien.
List<PeriodGroup<T>> groupByPeriod<T>(
  BuildContext context,
  List<T> items,
  DateTime Function(T) dateOf, {
  DateTime? now,
}) {
  final l10n = AppLocalizations.of(context)!;
  final locale =
      Localizations.localeOf(context).languageCode == 'en' ? 'en_CA' : 'fr_CA';
  final today = DateUtils.dateOnly(now ?? DateTime.now());
  final yesterday = today.subtract(const Duration(days: 1));
  final weekStart = today.subtract(const Duration(days: 6));

  final sorted = [...items]..sort((a, b) => dateOf(b).compareTo(dateOf(a)));
  final groups = <String, PeriodGroup<T>>{};
  for (final item in sorted) {
    final day = DateUtils.dateOnly(dateOf(item).toLocal());
    late final String id;
    late final String label;
    if (!day.isBefore(today)) {
      id = 'today';
      label = l10n.common_today;
    } else if (day == yesterday) {
      id = 'yesterday';
      label = l10n.common_yesterday;
    } else if (!day.isBefore(weekStart)) {
      id = 'week';
      label = l10n.common_last7Days;
    } else {
      id = 'm${day.year}-${day.month}';
      final month = DateFormat('MMMM yyyy', locale).format(day);
      label = month[0].toUpperCase() + month.substring(1);
    }
    groups.putIfAbsent(id, () => PeriodGroup<T>(id, label, <T>[]));
    groups[id]!.items.add(item);
  }
  return groups.values.toList();
}

/// Titre de groupe cliquable qui affiche ou masque son contenu.
class CollapsibleSection extends StatelessWidget {
  final String title;
  final int count;

  /// Pastille orange (ex. nombre de non lues), visible quand > 0.
  final int highlight;

  /// Texte a droite du titre (ex. total depense sur la periode).
  final String? trailing;
  final bool expanded;
  final VoidCallback onToggle;
  final Widget child;

  const CollapsibleSection({
    super.key,
    required this.title,
    required this.count,
    required this.expanded,
    required this.onToggle,
    required this.child,
    this.highlight = 0,
    this.trailing,
  });

  @override
  Widget build(BuildContext context) {
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Semantics(
          button: true,
          expanded: expanded,
          child: InkWell(
            onTap: onToggle,
            borderRadius: BorderRadius.circular(AppTheme.radiusMD),
            child: Padding(
              padding: const EdgeInsets.fromLTRB(4, 10, 2, 10),
              child: Row(
                children: [
                  Flexible(
                    child: Text(
                      title,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: AppTheme.labelLarge.copyWith(
                        fontWeight: FontWeight.w800,
                        color: AppTheme.textPrimary,
                      ),
                    ),
                  ),
                  const SizedBox(width: 8),
                  _Pill(
                    '$count',
                    background: AppTheme.surfaceContainer,
                    foreground: AppTheme.textSecondary,
                  ),
                  if (highlight > 0) ...[
                    const SizedBox(width: 6),
                    _Pill(
                      '$highlight',
                      background: AppTheme.accent,
                      foreground: Colors.white,
                    ),
                  ],
                  const Spacer(),
                  if (trailing != null) ...[
                    Text(trailing!, style: AppTheme.labelMedium),
                    const SizedBox(width: 6),
                  ],
                  AnimatedRotation(
                    turns: expanded ? 0.5 : 0,
                    duration: const Duration(milliseconds: 200),
                    child: Icon(
                      Icons.keyboard_arrow_down_rounded,
                      color: AppTheme.textSecondary,
                    ),
                  ),
                ],
              ),
            ),
          ),
        ),
        AnimatedSize(
          duration: const Duration(milliseconds: 220),
          curve: Curves.easeOut,
          alignment: Alignment.topCenter,
          child: expanded
              ? Padding(
                  padding: const EdgeInsets.only(bottom: 8),
                  child: child,
                )
              : const SizedBox(width: double.infinity),
        ),
      ],
    );
  }
}

/// Une option de la rangee de filtres.
class FilterOption<T> {
  final T value;
  final String label;
  final IconData? icon;
  final int? count;

  const FilterOption(this.value, this.label, {this.icon, this.count});
}

/// Rangee de filtres horizontale (un seul choix actif).
class FilterChipsBar<T> extends StatelessWidget {
  final List<FilterOption<T>> options;
  final T selected;
  final ValueChanged<T> onSelected;
  final EdgeInsetsGeometry padding;

  const FilterChipsBar({
    super.key,
    required this.options,
    required this.selected,
    required this.onSelected,
    this.padding = const EdgeInsets.fromLTRB(20, 14, 20, 4),
  });

  @override
  Widget build(BuildContext context) {
    return SingleChildScrollView(
      scrollDirection: Axis.horizontal,
      padding: padding,
      child: Row(
        children: [
          for (final option in options)
            Padding(
              padding: const EdgeInsets.only(right: 8),
              child: _FilterChip(
                option: option,
                selected: option.value == selected,
                onTap: () => onSelected(option.value),
              ),
            ),
        ],
      ),
    );
  }
}

class _FilterChip<T> extends StatelessWidget {
  final FilterOption<T> option;
  final bool selected;
  final VoidCallback onTap;

  const _FilterChip({
    required this.option,
    required this.selected,
    required this.onTap,
  });

  @override
  Widget build(BuildContext context) {
    final fg = selected ? AppTheme.onPrimary : AppTheme.textPrimary;
    return Semantics(
      selected: selected,
      button: true,
      child: Material(
        color: selected ? AppTheme.primary : AppTheme.surface,
        shape: StadiumBorder(
          side: BorderSide(
            color: selected ? AppTheme.primary : AppTheme.border,
          ),
        ),
        child: InkWell(
          onTap: onTap,
          customBorder: const StadiumBorder(),
          child: Padding(
            padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 9),
            child: Row(
              mainAxisSize: MainAxisSize.min,
              children: [
                if (option.icon != null) ...[
                  Icon(option.icon, size: 16, color: fg),
                  const SizedBox(width: 6),
                ],
                Text(
                  option.label,
                  style: AppTheme.labelMedium.copyWith(
                    color: fg,
                    fontWeight: FontWeight.w700,
                  ),
                ),
                if (option.count != null) ...[
                  const SizedBox(width: 6),
                  Text(
                    '${option.count}',
                    style: AppTheme.labelSmall.copyWith(
                      color: fg.withValues(alpha: 0.7),
                      fontWeight: FontWeight.w700,
                    ),
                  ),
                ],
              ],
            ),
          ),
        ),
      ),
    );
  }
}

class _Pill extends StatelessWidget {
  final String text;
  final Color background;
  final Color foreground;

  const _Pill(this.text, {required this.background, required this.foreground});

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 7, vertical: 1),
      decoration: BoxDecoration(
        color: background,
        borderRadius: BorderRadius.circular(AppTheme.radiusFull),
      ),
      child: Text(
        text,
        style: TextStyle(
          fontSize: 11,
          fontWeight: FontWeight.w800,
          color: foreground,
        ),
      ),
    );
  }
}
