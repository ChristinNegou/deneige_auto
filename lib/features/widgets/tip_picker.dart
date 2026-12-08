import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:intl/intl.dart';

import '../../core/theme/app_theme.dart';
import '../../l10n/app_localizations.dart';

/// Limites acceptees par le serveur (POST /reservations/:id/tip).
const double kMinTip = 1;
const double kMaxTip = 500;

/// Montant en dollars dans la langue de l'app : « 5 $ », « 2,50 $ », « $2.50 ».
String formatTip(BuildContext context, double amount) {
  final en = Localizations.localeOf(context).languageCode == 'en';
  final whole = amount == amount.roundToDouble();
  return NumberFormat.currency(
    locale: en ? 'en_CA' : 'fr_CA',
    symbol: '\$',
    decimalDigits: whole ? 0 : 2,
  ).format(amount);
}

/// Lit un montant saisi, avec virgule ou point ; null si vide ou illisible.
double? parseTip(String text) {
  final cleaned = text.trim().replaceAll(',', '.');
  if (cleaned.isEmpty) return null;
  final value = double.tryParse(cleaned);
  if (value == null) return null;
  return (value * 100).roundToDouble() / 100;
}

/// Choix du pourboire (montants proposes ou montant libre). Signale le
/// montant choisi (null = aucun) et s'il peut etre envoye.
class TipPicker extends StatefulWidget {
  final void Function(double? amount, bool valid) onChanged;

  const TipPicker({super.key, required this.onChanged});

  @override
  State<TipPicker> createState() => _TipPickerState();
}

class _TipPickerState extends State<TipPicker> {
  static const List<double> _options = [0, 2, 5, 10];

  double? _selected;
  bool _custom = false;
  bool _customInvalid = false;
  final _controller = TextEditingController();

  @override
  void dispose() {
    _controller.dispose();
    super.dispose();
  }

  void _pick(double amount) {
    HapticFeedback.selectionClick();
    setState(() {
      _custom = false;
      _customInvalid = false;
      _selected = amount;
    });
    widget.onChanged(amount > 0 ? amount : null, true);
  }

  void _openCustom() {
    HapticFeedback.selectionClick();
    setState(() {
      _custom = true;
      _selected = null;
    });
    _onCustomChanged(_controller.text);
  }

  // Le montant suit toujours le champ : vide = pas de pourboire
  void _onCustomChanged(String text) {
    final value = parseTip(text);
    final invalid = text.trim().isNotEmpty &&
        (value == null || value < kMinTip || value > kMaxTip);
    setState(() {
      _selected = invalid ? null : value;
      _customInvalid = invalid;
    });
    widget.onChanged(invalid ? null : value, !invalid);
  }

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context)!;
    return Column(
      children: [
        Text(
          l10n.rateTip_addTip,
          style: TextStyle(
            fontSize: 18,
            fontWeight: FontWeight.bold,
            color: AppTheme.textPrimary,
          ),
        ),
        const SizedBox(height: 8),
        Text(
          l10n.rateTip_allToWorker,
          style: TextStyle(color: AppTheme.textSecondary, fontSize: 13),
        ),
        const SizedBox(height: 16),
        Row(
          mainAxisAlignment: MainAxisAlignment.center,
          children: [
            for (final amount in _options)
              _chip(
                selected: !_custom && _selected == amount,
                onTap: () => _pick(amount),
                child: Text(
                  amount == 0 ? l10n.rateTip_noTip : formatTip(context, amount),
                  style: TextStyle(
                    color: !_custom && _selected == amount
                        ? AppTheme.onPrimary
                        : AppTheme.textPrimary,
                    fontWeight: FontWeight.bold,
                    fontSize: 16,
                  ),
                ),
              ),
            _chip(
              selected: _custom,
              onTap: _openCustom,
              child: Icon(
                Icons.edit,
                color: _custom ? AppTheme.onPrimary : AppTheme.textSecondary,
                size: 20,
              ),
            ),
          ],
        ),
        if (_custom) ...[
          const SizedBox(height: 16),
          SizedBox(
            width: 200,
            child: TextField(
              key: const Key('tip_custom_field'),
              controller: _controller,
              autofocus: true,
              keyboardType:
                  const TextInputType.numberWithOptions(decimal: true),
              inputFormatters: [
                FilteringTextInputFormatter.allow(RegExp(r'[0-9.,]')),
              ],
              textAlign: TextAlign.center,
              style: TextStyle(color: AppTheme.textPrimary),
              decoration: InputDecoration(
                hintText: l10n.rateTip_customHint,
                hintStyle: TextStyle(color: AppTheme.textTertiary),
                suffixText: '\$',
                suffixStyle: TextStyle(color: AppTheme.textSecondary),
                errorText: _customInvalid
                    ? l10n.rateTip_invalidAmount(formatTip(context, kMinTip),
                        formatTip(context, kMaxTip))
                    : null,
                errorMaxLines: 2,
                filled: true,
                fillColor: AppTheme.surfaceContainer,
                border: OutlineInputBorder(
                  borderRadius: BorderRadius.circular(12),
                  borderSide: BorderSide(color: AppTheme.border),
                ),
                enabledBorder: OutlineInputBorder(
                  borderRadius: BorderRadius.circular(12),
                  borderSide: BorderSide(color: AppTheme.border),
                ),
                contentPadding:
                    const EdgeInsets.symmetric(horizontal: 16, vertical: 12),
              ),
              onChanged: _onCustomChanged,
            ),
          ),
        ],
      ],
    );
  }

  Widget _chip({
    required bool selected,
    required VoidCallback onTap,
    required Widget child,
  }) {
    return GestureDetector(
      onTap: onTap,
      child: AnimatedContainer(
        duration: const Duration(milliseconds: 200),
        margin: const EdgeInsets.symmetric(horizontal: 6),
        padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 12),
        decoration: BoxDecoration(
          color: selected ? AppTheme.textPrimary : AppTheme.surfaceContainer,
          borderRadius: BorderRadius.circular(12),
          border: Border.all(
            color: selected ? AppTheme.textPrimary : AppTheme.border,
            width: 2,
          ),
        ),
        child: child,
      ),
    );
  }
}
