import 'dart:async';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_bloc/flutter_bloc.dart';
import '../../../../core/constants/app_routes.dart';
import '../../../../core/theme/app_theme.dart';
import '../../../../l10n/app_localizations.dart';
import '../bloc/auth_bloc.dart';
import '../bloc/auth_event.dart';
import '../bloc/auth_state.dart';
import 'package:deneige_auto/core/widgets/gradient_app_bar.dart';
import 'package:deneige_auto/core/widgets/illustration_scene.dart';

/// Écran de vérification du numéro de téléphone par SMS OTP
class PhoneVerificationScreen extends StatefulWidget {
  final String phoneNumber;
  final String email;
  final String password;
  final String firstName;
  final String lastName;

  /// Format AAAA-MM-JJ.
  final String dateOfBirth;
  final String role;

  const PhoneVerificationScreen({
    super.key,
    required this.phoneNumber,
    required this.email,
    required this.password,
    required this.firstName,
    required this.lastName,
    required this.dateOfBirth,
    required this.role,
  });

  @override
  State<PhoneVerificationScreen> createState() =>
      _PhoneVerificationScreenState();
}

class _PhoneVerificationScreenState extends State<PhoneVerificationScreen> {
  final List<TextEditingController> _controllers = List.generate(
    6,
    (_) => TextEditingController(),
  );
  final List<FocusNode> _focusNodes = List.generate(6, (_) => FocusNode());

  Timer? _resendTimer;
  int _resendCountdown = 60;
  bool _canResend = false;
  bool _isVerifying = false;
  String? _errorMessage;
  String? _devCode; // Code en mode développement

  @override
  void initState() {
    super.initState();
    _startResendTimer();
    // Envoyer le code automatiquement au chargement
    WidgetsBinding.instance.addPostFrameCallback((_) {
      _sendVerificationCode();
    });
  }

  @override
  void dispose() {
    _resendTimer?.cancel();
    _resendTimer = null;
    for (var controller in _controllers) {
      controller.dispose();
    }
    _controllers.clear();
    for (var node in _focusNodes) {
      node.dispose();
    }
    _focusNodes.clear();
    super.dispose();
  }

  void _startResendTimer() {
    _canResend = false;
    _resendCountdown = 60;
    _resendTimer?.cancel();
    _resendTimer = Timer.periodic(const Duration(seconds: 1), (timer) {
      if (_resendCountdown > 0) {
        setState(() {
          _resendCountdown--;
        });
      } else {
        setState(() {
          _canResend = true;
        });
        timer.cancel();
      }
    });
  }

  void _sendVerificationCode() {
    context.read<AuthBloc>().add(
          SendPhoneVerificationCode(
            phoneNumber: widget.phoneNumber,
            email: widget.email,
            password: widget.password,
            firstName: widget.firstName,
            lastName: widget.lastName,
            dateOfBirth: widget.dateOfBirth,
            role: widget.role,
          ),
        );
  }

  void _resendCode() {
    if (!_canResend) return;
    _clearCode();
    _startResendTimer();
    context.read<AuthBloc>().add(
          ResendPhoneVerificationCode(phoneNumber: widget.phoneNumber),
        );
  }

  void _clearCode() {
    for (var controller in _controllers) {
      controller.clear();
    }
    _focusNodes[0].requestFocus();
  }

  String _getEnteredCode() {
    return _controllers.map((c) => c.text).join();
  }

  void _verifyCode() {
    final l10n = AppLocalizations.of(context)!;
    final code = _getEnteredCode();
    if (code.length != 6) {
      setState(() {
        _errorMessage = l10n.phoneVerification_invalidCode;
      });
      return;
    }

    setState(() {
      _isVerifying = true;
      _errorMessage = null;
    });

    context.read<AuthBloc>().add(
          VerifyPhoneCode(
            phoneNumber: widget.phoneNumber,
            code: code,
          ),
        );
  }

  void _onDigitEntered(int index, String value) {
    if (value.length == 1) {
      // Passer au champ suivant
      if (index < 5) {
        _focusNodes[index + 1].requestFocus();
      } else {
        // Dernier champ, vérifier automatiquement
        _focusNodes[index].unfocus();
        _verifyCode();
      }
    }
  }

  void _onKeyPressed(int index, KeyEvent event) {
    if (event is KeyDownEvent) {
      if (event.logicalKey == LogicalKeyboardKey.backspace) {
        if (_controllers[index].text.isEmpty && index > 0) {
          _focusNodes[index - 1].requestFocus();
          _controllers[index - 1].clear();
        }
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context)!;

    return BlocListener<AuthBloc, AuthState>(
      listener: (context, state) {
        if (state is PhoneCodeSent) {
          // Code envoyé avec succès
          if (state.devCode != null) {
            setState(() {
              _devCode = state.devCode;
            });
          }
          ScaffoldMessenger.of(context).showSnackBar(
            SnackBar(
              content: Text(l10n.phoneVerification_codeSent),
              backgroundColor: AppTheme.success,
            ),
          );
        } else if (state is PhoneVerificationSuccess) {
          // Vérification réussie, compte créé
          Navigator.of(context).pushNamedAndRemoveUntil(
            AppRoutes.home,
            (route) => false,
          );
        } else if (state is AuthError) {
          setState(() {
            _isVerifying = false;
            _errorMessage = state.message;
          });
        } else if (state is AuthAuthenticated) {
          // Compte créé via la vérification
          Navigator.of(context).pushNamedAndRemoveUntil(
            AppRoutes.home,
            (route) => false,
          );
        }
      },
      child: Scaffold(
        backgroundColor: AppTheme.background,
        appBar: GradientAppBar(
          title: l10n.phoneVerification_title,
          image: PromoImages.mobilePhone,
          colors: PromoGradients.teal,
        ),
        body: SafeArea(
          child: SingleChildScrollView(
            padding: const EdgeInsets.all(24),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.center,
              children: [
                const SizedBox(height: 20),

                // Icône
                Container(
                  width: 100,
                  height: 100,
                  decoration: BoxDecoration(
                    color: AppTheme.primaryLight,
                    shape: BoxShape.circle,
                  ),
                  child: Icon(
                    Icons.sms_outlined,
                    size: 44,
                    color: AppTheme.primary,
                  ),
                ),

                const SizedBox(height: 32),

                // Titre
                Text(
                  l10n.phoneVerification_subtitle,
                  style: TextStyle(
                    fontSize: 28,
                    fontWeight: FontWeight.w800,
                    letterSpacing: -0.6,
                    color: AppTheme.textPrimary,
                  ),
                  textAlign: TextAlign.center,
                ),

                const SizedBox(height: 12),

                // Description
                Text(
                  l10n.phoneVerification_enterCode,
                  style: TextStyle(
                    fontSize: 16,
                    color: AppTheme.textSecondary,
                  ),
                  textAlign: TextAlign.center,
                ),

                const SizedBox(height: 8),

                // Numéro de téléphone
                Text(
                  widget.phoneNumber,
                  style: TextStyle(
                    fontSize: 18,
                    fontWeight: FontWeight.w800,
                    color: AppTheme.textPrimary,
                  ),
                ),

                const SizedBox(height: 40),

                // Code en mode dev
                if (_devCode != null) ...[
                  Container(
                    padding: const EdgeInsets.all(16),
                    decoration: BoxDecoration(
                      color: AppTheme.warningLight,
                      borderRadius: BorderRadius.circular(12),
                      border: Border.all(
                          color: AppTheme.warning.withValues(alpha: 0.5)),
                    ),
                    child: Row(
                      mainAxisAlignment: MainAxisAlignment.center,
                      children: [
                        Icon(Icons.bug_report, color: AppTheme.warning),
                        const SizedBox(width: 12),
                        Text(
                          l10n.phoneVerification_devCode(_devCode!),
                          style: TextStyle(
                            fontWeight: FontWeight.bold,
                            color: AppTheme.warning,
                          ),
                        ),
                      ],
                    ),
                  ),
                  const SizedBox(height: 24),
                ],

                // Champs OTP
                Row(
                  mainAxisAlignment: MainAxisAlignment.spaceEvenly,
                  children: List.generate(6, (index) {
                    return SizedBox(
                      width: 50,
                      height: 60,
                      child: KeyboardListener(
                        focusNode: FocusNode(),
                        onKeyEvent: (event) => _onKeyPressed(index, event),
                        child: TextField(
                          controller: _controllers[index],
                          focusNode: _focusNodes[index],
                          textAlign: TextAlign.center,
                          textAlignVertical: TextAlignVertical.center,
                          keyboardType: TextInputType.number,
                          maxLength: 1,
                          style: TextStyle(
                            fontSize: 26,
                            height: 1.2,
                            fontWeight: FontWeight.w800,
                            color: AppTheme.textPrimary,
                          ),
                          decoration: InputDecoration(
                            counterText: '',
                            // Sans marge interne : celle du theme (16 px de
                            // chaque cote) coupait le chiffre dans la case.
                            contentPadding: EdgeInsets.zero,
                            isDense: true,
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
                            focusedBorder: OutlineInputBorder(
                              borderRadius: BorderRadius.circular(12),
                              borderSide: BorderSide(
                                color: AppTheme.primary2,
                                width: 2,
                              ),
                            ),
                            errorBorder: OutlineInputBorder(
                              borderRadius: BorderRadius.circular(12),
                              borderSide: BorderSide(color: AppTheme.error),
                            ),
                          ),
                          inputFormatters: [
                            FilteringTextInputFormatter.digitsOnly,
                          ],
                          onChanged: (value) => _onDigitEntered(index, value),
                        ),
                      ),
                    );
                  }),
                ),

                const SizedBox(height: 16),

                // Message d'erreur
                if (_errorMessage != null)
                  Container(
                    padding: const EdgeInsets.all(12),
                    decoration: BoxDecoration(
                      color: AppTheme.errorLight,
                      borderRadius: BorderRadius.circular(8),
                      border: Border.all(
                          color: AppTheme.error.withValues(alpha: 0.3)),
                    ),
                    child: Row(
                      children: [
                        Icon(Icons.error_outline, color: AppTheme.error),
                        const SizedBox(width: 8),
                        Expanded(
                          child: Text(
                            _errorMessage!,
                            style: TextStyle(color: AppTheme.error),
                          ),
                        ),
                      ],
                    ),
                  ),

                const SizedBox(height: 32),

                // Bouton vérifier
                SizedBox(
                  width: double.infinity,
                  height: 56,
                  child: ElevatedButton(
                    onPressed: _isVerifying ? null : _verifyCode,
                    style: ElevatedButton.styleFrom(
                      backgroundColor: AppTheme.primary,
                      foregroundColor: AppTheme.onPrimary,
                      disabledBackgroundColor: AppTheme.surfaceContainer,
                      disabledForegroundColor: AppTheme.textTertiary,
                      shape: RoundedRectangleBorder(
                        borderRadius: BorderRadius.circular(12),
                      ),
                    ),
                    child: _isVerifying
                        ? SizedBox(
                            width: 24,
                            height: 24,
                            child: CircularProgressIndicator(
                              color: AppTheme.onPrimary,
                              strokeWidth: 2,
                            ),
                          )
                        : Text(
                            l10n.phoneVerification_verify,
                            style: const TextStyle(
                              fontSize: 18,
                              fontWeight: FontWeight.bold,
                            ),
                          ),
                  ),
                ),

                const SizedBox(height: 24),

                // Renvoyer le code
                Row(
                  mainAxisAlignment: MainAxisAlignment.center,
                  children: [
                    Text(
                      l10n.phoneVerification_noCode,
                      style: TextStyle(color: AppTheme.textSecondary),
                    ),
                    if (_canResend)
                      TextButton(
                        onPressed: _resendCode,
                        child: Text(
                          l10n.phoneVerification_resend,
                          style: TextStyle(
                            color: AppTheme.primary2,
                            fontWeight: FontWeight.bold,
                          ),
                        ),
                      )
                    else
                      Text(
                        l10n.phoneVerification_resendIn(_resendCountdown),
                        style: TextStyle(
                          color: AppTheme.textTertiary,
                          fontWeight: FontWeight.w500,
                        ),
                      ),
                  ],
                ),

                const SizedBox(height: 16),

                // Modifier le numéro
                TextButton.icon(
                  onPressed: () => Navigator.pop(context),
                  icon:
                      Icon(Icons.edit, size: 18, color: AppTheme.textSecondary),
                  label: Text(
                    l10n.phoneVerification_changeNumber,
                    style: TextStyle(color: AppTheme.textSecondary),
                  ),
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}
