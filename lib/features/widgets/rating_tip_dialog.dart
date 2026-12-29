import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import '../../core/theme/app_theme.dart';
import '../../l10n/app_localizations.dart';
import 'tip_picker.dart';

class RatingTipDialog extends StatefulWidget {
  final String workerName;
  final double servicePrice;
  final Function(int rating, double? tip, String? comment) onSubmit;

  const RatingTipDialog({
    super.key,
    required this.workerName,
    required this.servicePrice,
    required this.onSubmit,
  });

  static Future<void> show(
    BuildContext context, {
    required String workerName,
    required double servicePrice,
    required Function(int rating, double? tip, String? comment) onSubmit,
  }) {
    return showModalBottomSheet(
      context: context,
      isScrollControlled: true,
      backgroundColor: Colors.transparent,
      builder: (context) => RatingTipDialog(
        workerName: workerName,
        servicePrice: servicePrice,
        onSubmit: onSubmit,
      ),
    );
  }

  @override
  State<RatingTipDialog> createState() => _RatingTipDialogState();
}

class _RatingTipDialogState extends State<RatingTipDialog> {
  int _rating = 0;
  double? _selectedTip;
  bool _tipValid = true;
  final _commentController = TextEditingController();

  @override
  void dispose() {
    _commentController.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context)!;
    return Container(
      decoration: BoxDecoration(
        color: AppTheme.surface,
        borderRadius: const BorderRadius.vertical(top: Radius.circular(24)),
      ),
      padding: EdgeInsets.only(
        bottom: MediaQuery.of(context).viewInsets.bottom,
      ),
      child: SingleChildScrollView(
        child: Padding(
          padding: const EdgeInsets.all(24),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              // Handle bar
              Container(
                width: 40,
                height: 4,
                decoration: BoxDecoration(
                  color: AppTheme.border,
                  borderRadius: BorderRadius.circular(2),
                ),
              ),
              const SizedBox(height: 24),

              // Header
              Container(
                padding: const EdgeInsets.all(16),
                decoration: BoxDecoration(
                  color: AppTheme.successLight,
                  borderRadius: BorderRadius.circular(16),
                  border: Border.all(
                      color: AppTheme.success.withValues(alpha: 0.3)),
                ),
                child: Row(
                  children: [
                    Container(
                      padding: const EdgeInsets.all(12),
                      decoration: BoxDecoration(
                        color: AppTheme.success.withValues(alpha: 0.2),
                        shape: BoxShape.circle,
                      ),
                      child: Icon(
                        Icons.check_circle,
                        color: AppTheme.success,
                        size: 32,
                      ),
                    ),
                    const SizedBox(width: 16),
                    Expanded(
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Text(
                            l10n.rateTip_title,
                            style: TextStyle(
                              color: AppTheme.success,
                              fontSize: 18,
                              fontWeight: FontWeight.bold,
                            ),
                          ),
                          Text(
                            l10n.rateTip_by(widget.workerName),
                            style: TextStyle(
                              color: AppTheme.textSecondary,
                              fontSize: 14,
                            ),
                          ),
                        ],
                      ),
                    ),
                  ],
                ),
              ),

              const SizedBox(height: 32),

              // Rating section
              Text(
                l10n.rateTip_howWasIt,
                style: TextStyle(
                  fontSize: 18,
                  fontWeight: FontWeight.bold,
                  color: AppTheme.textPrimary,
                ),
              ),
              const SizedBox(height: 16),
              Row(
                mainAxisAlignment: MainAxisAlignment.center,
                children: List.generate(5, (index) {
                  final starNumber = index + 1;
                  final isSelected = starNumber <= _rating;
                  return GestureDetector(
                    onTap: () {
                      HapticFeedback.lightImpact();
                      setState(() {
                        _rating = starNumber;
                      });
                    },
                    child: AnimatedContainer(
                      duration: const Duration(milliseconds: 200),
                      padding: const EdgeInsets.all(8),
                      child: Icon(
                        isSelected ? Icons.star : Icons.star_border,
                        color: isSelected
                            ? AppTheme.warning
                            : AppTheme.textTertiary,
                        size: 44,
                      ),
                    ),
                  );
                }),
              ),
              if (_rating > 0)
                AnimatedOpacity(
                  opacity: 1,
                  duration: const Duration(milliseconds: 200),
                  child: Padding(
                    padding: const EdgeInsets.only(top: 8),
                    child: Text(
                      _getRatingText(l10n, _rating),
                      style: TextStyle(
                        color: AppTheme.textSecondary,
                        fontSize: 14,
                      ),
                    ),
                  ),
                ),

              const SizedBox(height: 32),

              // Tip section
              TipPicker(
                onChanged: (amount, valid) => setState(() {
                  _selectedTip = amount;
                  _tipValid = valid;
                }),
              ),

              const SizedBox(height: 24),

              // Comment section
              TextField(
                controller: _commentController,
                maxLines: 3,
                style: TextStyle(color: AppTheme.textPrimary),
                decoration: InputDecoration(
                  hintText: l10n.rateTip_comment,
                  hintStyle: TextStyle(color: AppTheme.textTertiary),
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
                  contentPadding: const EdgeInsets.all(16),
                ),
              ),

              const SizedBox(height: 24),

              // Total
              if (_selectedTip != null && _selectedTip! > 0)
                Container(
                  padding: const EdgeInsets.all(16),
                  decoration: BoxDecoration(
                    color: AppTheme.successLight,
                    borderRadius: BorderRadius.circular(12),
                    border: Border.all(
                        color: AppTheme.success.withValues(alpha: 0.3)),
                  ),
                  child: Row(
                    mainAxisAlignment: MainAxisAlignment.spaceBetween,
                    children: [
                      Text(
                        l10n.rateTip_tip,
                        style: TextStyle(
                          fontSize: 16,
                          fontWeight: FontWeight.w500,
                          color: AppTheme.textPrimary,
                        ),
                      ),
                      Text(
                        '+ ${formatTip(context, _selectedTip!)}',
                        style: TextStyle(
                          fontSize: 18,
                          fontWeight: FontWeight.bold,
                          color: AppTheme.success,
                        ),
                      ),
                    ],
                  ),
                ),

              const SizedBox(height: 24),

              // Submit button
              SizedBox(
                width: double.infinity,
                child: ElevatedButton(
                  // Montant libre hors limites : on ne l'envoie pas
                  onPressed: _rating > 0 && _tipValid
                      ? () {
                          HapticFeedback.mediumImpact();
                          widget.onSubmit(
                            _rating,
                            _selectedTip,
                            _commentController.text.isNotEmpty
                                ? _commentController.text
                                : null,
                          );
                          Navigator.pop(context);
                        }
                      : null,
                  style: ElevatedButton.styleFrom(
                    backgroundColor: AppTheme.primary,
                    foregroundColor: AppTheme.onPrimary,
                    padding: const EdgeInsets.symmetric(vertical: 16),
                    shape: RoundedRectangleBorder(
                      borderRadius: BorderRadius.circular(12),
                    ),
                    disabledBackgroundColor: AppTheme.surfaceContainer,
                    disabledForegroundColor: AppTheme.textTertiary,
                  ),
                  child: Text(
                    _selectedTip != null && _selectedTip! > 0
                        ? l10n.rateTip_sendWithTip(
                            formatTip(context, _selectedTip!))
                        : l10n.rateTip_send,
                    style: const TextStyle(
                      fontSize: 16,
                      fontWeight: FontWeight.bold,
                    ),
                  ),
                ),
              ),

              const SizedBox(height: 12),

              // Skip button
              TextButton(
                onPressed: () => Navigator.pop(context),
                child: Text(
                  l10n.rateTip_later,
                  style: TextStyle(
                    color: AppTheme.textSecondary,
                    fontSize: 14,
                  ),
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }

  String _getRatingText(AppLocalizations l10n, int rating) {
    switch (rating) {
      case 1:
        return l10n.rateTip_rating1;
      case 2:
        return l10n.rateTip_rating2;
      case 3:
        return l10n.rateTip_rating3;
      case 4:
        return l10n.rateTip_rating4;
      case 5:
        return l10n.rateTip_rating5;
      default:
        return '';
    }
  }
}
