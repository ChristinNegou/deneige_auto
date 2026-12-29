import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:cached_network_image/cached_network_image.dart';

import '../../core/theme/app_theme.dart';
import '../../l10n/app_localizations.dart';
import '../reservation/domain/entities/reservation.dart';
import 'tip_picker.dart';
import 'package:deneige_auto/core/widgets/gradient_app_bar.dart';
import 'package:deneige_auto/core/widgets/illustration_scene.dart';

class ServiceCompletedDialog extends StatefulWidget {
  final Reservation reservation;
  final Function(int rating, double? tip, String? comment) onSubmitRating;
  final VoidCallback? onViewDetails;

  const ServiceCompletedDialog({
    super.key,
    required this.reservation,
    required this.onSubmitRating,
    this.onViewDetails,
  });

  static Future<void> show(
    BuildContext context, {
    required Reservation reservation,
    required Function(int rating, double? tip, String? comment) onSubmitRating,
    VoidCallback? onViewDetails,
  }) {
    return showModalBottomSheet(
      context: context,
      isScrollControlled: true,
      backgroundColor: Colors.transparent,
      isDismissible: false,
      enableDrag: false,
      builder: (context) => ServiceCompletedDialog(
        reservation: reservation,
        onSubmitRating: onSubmitRating,
        onViewDetails: onViewDetails,
      ),
    );
  }

  @override
  State<ServiceCompletedDialog> createState() => _ServiceCompletedDialogState();
}

class _ServiceCompletedDialogState extends State<ServiceCompletedDialog>
    with SingleTickerProviderStateMixin {
  int _rating = 0;
  double? _selectedTip;
  bool _tipValid = true;
  final _commentController = TextEditingController();
  bool _showFullPhoto = false;

  late AnimationController _animationController;
  late Animation<double> _scaleAnimation;

  @override
  void initState() {
    super.initState();
    _animationController = AnimationController(
      vsync: this,
      duration: const Duration(milliseconds: 600),
    );
    _scaleAnimation = CurvedAnimation(
      parent: _animationController,
      curve: Curves.elasticOut,
    );
    _animationController.forward();

    // Play success haptic
    HapticFeedback.heavyImpact();
  }

  @override
  void dispose() {
    _animationController.dispose();
    _commentController.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context)!;
    return Container(
      constraints: BoxConstraints(
        maxHeight: MediaQuery.of(context).size.height * 0.92,
      ),
      decoration: BoxDecoration(
        color: AppTheme.surface,
        borderRadius: const BorderRadius.vertical(top: Radius.circular(24)),
      ),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          // Handle bar
          Container(
            margin: const EdgeInsets.only(top: 12),
            width: 40,
            height: 4,
            decoration: BoxDecoration(
              color: AppTheme.border,
              borderRadius: BorderRadius.circular(2),
            ),
          ),

          Flexible(
            child: SingleChildScrollView(
              padding: EdgeInsets.only(
                bottom: MediaQuery.of(context).viewInsets.bottom + 24,
              ),
              child: Padding(
                padding: const EdgeInsets.all(24),
                child: Column(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    // Success Header with animation
                    ScaleTransition(
                      scale: _scaleAnimation,
                      child: Container(
                        padding: const EdgeInsets.all(20),
                        decoration: BoxDecoration(
                          color: AppTheme.successLight,
                          borderRadius: BorderRadius.circular(20),
                          border: Border.all(
                            color: AppTheme.success.withValues(alpha: 0.3),
                          ),
                          boxShadow: [
                            BoxShadow(
                              color: AppTheme.success.withValues(alpha: 0.2),
                              blurRadius: 20,
                              offset: const Offset(0, 10),
                            ),
                          ],
                        ),
                        child: Column(
                          children: [
                            Container(
                              padding: const EdgeInsets.all(16),
                              decoration: BoxDecoration(
                                color: AppTheme.success.withValues(alpha: 0.2),
                                shape: BoxShape.circle,
                              ),
                              child: Icon(
                                Icons.check_circle,
                                color: AppTheme.success,
                                size: 48,
                              ),
                            ),
                            const SizedBox(height: 16),
                            Text(
                              l10n.rateTip_title,
                              style: TextStyle(
                                color: AppTheme.success,
                                fontSize: 24,
                                fontWeight: FontWeight.bold,
                              ),
                            ),
                            const SizedBox(height: 8),
                            Text(
                              l10n.rateTip_by(widget.reservation.workerName ??
                                  l10n.rateTip_yourWorker),
                              style: TextStyle(
                                color: AppTheme.textSecondary,
                                fontSize: 16,
                              ),
                            ),
                          ],
                        ),
                      ),
                    ),

                    const SizedBox(height: 24),

                    // Photo Result Section
                    if (widget.reservation.afterPhotoUrl != null) ...[
                      _buildPhotoSection(),
                      const SizedBox(height: 24),
                    ],

                    // Service Summary
                    _buildServiceSummary(),

                    const SizedBox(height: 24),

                    // Rating section
                    _buildRatingSection(),

                    const SizedBox(height: 24),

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

                    // Total summary
                    if (_selectedTip != null && _selectedTip! > 0)
                      _buildTotalSummary(),

                    const SizedBox(height: 16),

                    // Action buttons
                    _buildActionButtons(),
                  ],
                ),
              ),
            ),
          ),
        ],
      ),
    );
  }

  Widget _buildPhotoSection() {
    final l10n = AppLocalizations.of(context)!;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Row(
          children: [
            Icon(Icons.photo_camera, color: AppTheme.textSecondary, size: 20),
            const SizedBox(width: 8),
            Text(
              l10n.rateTip_resultPhoto,
              style: TextStyle(
                fontSize: 16,
                fontWeight: FontWeight.bold,
                color: AppTheme.textPrimary,
              ),
            ),
            const Spacer(),
            TextButton.icon(
              onPressed: () {
                setState(() {
                  _showFullPhoto = !_showFullPhoto;
                });
              },
              icon: Icon(
                _showFullPhoto ? Icons.fullscreen_exit : Icons.fullscreen,
                size: 18,
                color: AppTheme.textSecondary,
              ),
              label: Text(
                _showFullPhoto ? l10n.rateTip_collapse : l10n.rateTip_expand,
                style: TextStyle(color: AppTheme.textSecondary),
              ),
            ),
          ],
        ),
        const SizedBox(height: 12),
        GestureDetector(
          onTap: () => _showPhotoFullscreen(context),
          child: ClipRRect(
            borderRadius: BorderRadius.circular(16),
            child: AnimatedContainer(
              duration: const Duration(milliseconds: 300),
              height: _showFullPhoto ? 300 : 180,
              width: double.infinity,
              child: CachedNetworkImage(
                imageUrl: widget.reservation.afterPhotoUrl!,
                fit: BoxFit.cover,
                placeholder: (context, url) => Container(
                  color: AppTheme.surfaceContainer,
                  child: Center(
                    child: CircularProgressIndicator(
                      color: AppTheme.textPrimary,
                    ),
                  ),
                ),
                errorWidget: (context, url, error) => Container(
                  color: AppTheme.surfaceContainer,
                  child: Column(
                    mainAxisAlignment: MainAxisAlignment.center,
                    children: [
                      Icon(Icons.error, color: AppTheme.textTertiary, size: 40),
                      const SizedBox(height: 8),
                      Text(
                        l10n.rateTip_photoUnavailable,
                        style: TextStyle(color: AppTheme.textTertiary),
                      ),
                    ],
                  ),
                ),
              ),
            ),
          ),
        ),
        const SizedBox(height: 8),
        Center(
          child: Text(
            l10n.rateTip_tapFullScreen,
            style: TextStyle(
              fontSize: 12,
              color: AppTheme.textTertiary,
            ),
          ),
        ),
      ],
    );
  }

  void _showPhotoFullscreen(BuildContext context) {
    if (widget.reservation.afterPhotoUrl == null) return;

    Navigator.push(
      context,
      MaterialPageRoute(
        builder: (context) => Scaffold(
          backgroundColor: AppTheme.background,
          appBar: GradientAppBar(
            title: AppLocalizations.of(context)!.rateTip_resultPhoto,
            image: PromoImages.sparkles,
            colors: PromoGradients.teal,
          ),
          body: Center(
            child: InteractiveViewer(
              child: CachedNetworkImage(
                imageUrl: widget.reservation.afterPhotoUrl!,
                fit: BoxFit.contain,
                placeholder: (context, url) => Center(
                  child: CircularProgressIndicator(color: AppTheme.textPrimary),
                ),
                errorWidget: (context, url, error) => Icon(
                  Icons.error,
                  color: AppTheme.textPrimary,
                  size: 48,
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }

  Widget _buildServiceSummary() {
    final l10n = AppLocalizations.of(context)!;
    return Container(
      padding: const EdgeInsets.all(16),
      decoration: BoxDecoration(
        color: AppTheme.surfaceContainer,
        borderRadius: BorderRadius.circular(16),
        border: Border.all(color: AppTheme.border),
      ),
      child: Column(
        children: [
          Row(
            children: [
              Icon(Icons.directions_car,
                  color: AppTheme.textSecondary, size: 20),
              const SizedBox(width: 12),
              Expanded(
                child: Text(
                  '${widget.reservation.vehicle.make} ${widget.reservation.vehicle.model}',
                  style: TextStyle(
                    fontWeight: FontWeight.w500,
                    color: AppTheme.textPrimary,
                  ),
                ),
              ),
            ],
          ),
          const SizedBox(height: 12),
          Row(
            children: [
              Icon(Icons.location_on, color: AppTheme.textSecondary, size: 20),
              const SizedBox(width: 12),
              Expanded(
                child: Text(
                  widget.reservation.parkingSpot.displayName,
                  style: TextStyle(color: AppTheme.textSecondary),
                ),
              ),
            ],
          ),
          Divider(height: 24, color: AppTheme.border),
          Row(
            mainAxisAlignment: MainAxisAlignment.spaceBetween,
            children: [
              Text(
                l10n.rateTip_servicePrice,
                style: TextStyle(color: AppTheme.textSecondary),
              ),
              Text(
                '${widget.reservation.totalPrice.toStringAsFixed(2)} \$',
                style: TextStyle(
                  fontSize: 18,
                  fontWeight: FontWeight.bold,
                  color: AppTheme.textPrimary,
                ),
              ),
            ],
          ),
        ],
      ),
    );
  }

  Widget _buildRatingSection() {
    final l10n = AppLocalizations.of(context)!;
    return Column(
      children: [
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
                  color: isSelected ? AppTheme.warning : AppTheme.textTertiary,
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
      ],
    );
  }

  Widget _buildTotalSummary() {
    final l10n = AppLocalizations.of(context)!;
    return Container(
      padding: const EdgeInsets.all(16),
      decoration: BoxDecoration(
        color: AppTheme.successLight,
        borderRadius: BorderRadius.circular(12),
        border: Border.all(color: AppTheme.success.withValues(alpha: 0.3)),
      ),
      child: Row(
        mainAxisAlignment: MainAxisAlignment.spaceBetween,
        children: [
          Row(
            children: [
              Icon(Icons.favorite, color: AppTheme.success, size: 20),
              const SizedBox(width: 8),
              Text(
                l10n.rateTip_tip,
                style: TextStyle(
                  fontSize: 16,
                  fontWeight: FontWeight.w500,
                  color: AppTheme.textPrimary,
                ),
              ),
            ],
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
    );
  }

  Widget _buildActionButtons() {
    final l10n = AppLocalizations.of(context)!;
    return Column(
      children: [
        // Submit button
        SizedBox(
          width: double.infinity,
          child: ElevatedButton(
            // Montant libre hors limites : on ne l'envoie pas
            onPressed: _rating > 0 && _tipValid
                ? () {
                    HapticFeedback.mediumImpact();
                    widget.onSubmitRating(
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
                  ? l10n.rateTip_sendWithTip(formatTip(context, _selectedTip!))
                  : l10n.rateTip_send,
              style: const TextStyle(
                fontSize: 16,
                fontWeight: FontWeight.bold,
              ),
            ),
          ),
        ),

        const SizedBox(height: 12),

        // View details button
        if (widget.onViewDetails != null)
          TextButton.icon(
            onPressed: () {
              Navigator.pop(context);
              widget.onViewDetails!();
            },
            icon: Icon(Icons.visibility, color: AppTheme.textSecondary),
            label: Text(
              l10n.rateTip_viewDetails,
              style: TextStyle(color: AppTheme.textSecondary),
            ),
          ),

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
