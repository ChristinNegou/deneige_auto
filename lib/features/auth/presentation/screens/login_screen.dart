import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_bloc/flutter_bloc.dart';
import '../../../../core/constants/app_routes.dart';
import '../../../../core/theme/app_theme.dart';
import '../../../../core/widgets/illustration_scene.dart';
import '../../../../core/widgets/suspension_dialog.dart';
import '../../../../l10n/app_localizations.dart';
import '../../../legal/presentation/pages/legal_page.dart';
import '../bloc/auth_bloc.dart';
import '../bloc/auth_event.dart';
import '../bloc/auth_state.dart';
import '../widgets/auth_gradient_header.dart';

class LoginScreen extends StatefulWidget {
  const LoginScreen({super.key});

  @override
  State<LoginScreen> createState() => _LoginScreenState();
}

class _LoginScreenState extends State<LoginScreen> {
  final _formKey = GlobalKey<FormState>();
  final _emailController = TextEditingController();
  final _passwordController = TextEditingController();
  bool _obscurePassword = true;

  @override
  void dispose() {
    _emailController.dispose();
    _passwordController.dispose();
    super.dispose();
  }

  void _handleLogin() {
    final formState = _formKey.currentState;
    if (formState != null && formState.validate()) {
      context.read<AuthBloc>().add(
            LoginRequested(
              email: _emailController.text.trim(),
              password: _passwordController.text,
            ),
          );
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context)!;

    return AnnotatedRegion<SystemUiOverlayStyle>(
      // Icones claires sur l'en-tete en degrade
      value: SystemUiOverlayStyle.light,
      child: Scaffold(
        backgroundColor: AppTheme.background,
        body: BlocConsumer<AuthBloc, AuthState>(
          listener: (context, state) {
            if (state is AuthAuthenticated) {
              Navigator.of(context).pushNamedAndRemoveUntil(
                AppRoutes.home,
                (route) => false,
              );
            } else if (state is UserSuspended) {
              // Afficher le popup de suspension
              SuspensionDialog.show(
                context,
                message: state.message,
                reason: state.reason,
                suspendedUntilDisplay: state.suspendedUntilDisplay,
              );
            } else if (state is AuthError) {
              ScaffoldMessenger.of(context).showSnackBar(
                SnackBar(
                  content: Text(state.message),
                  backgroundColor: AppTheme.error,
                  behavior: SnackBarBehavior.floating,
                  shape: RoundedRectangleBorder(
                    borderRadius: BorderRadius.circular(AppTheme.radiusSM),
                  ),
                ),
              );
            }
          },
          builder: (context, state) {
            final isLoading = state is AuthLoading;

            return SingleChildScrollView(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  // En-tete en degrade : illustrations et bienvenue
                  _buildHeader(l10n),
                  SafeArea(
                    top: false,
                    child: Padding(
                      padding: const EdgeInsets.fromLTRB(24, 28, 24, 24),
                      child: Form(
                        key: _formKey,
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.stretch,
                          children: [
                            // Formulaire de connexion
                            _buildLoginForm(isLoading, l10n),

                            const SizedBox(height: 24),

                            // Lien inscription
                            _buildSignUpLink(l10n),

                            const SizedBox(height: 32),

                            // Liens légaux
                            const LegalLinksWidget(),
                          ],
                        ),
                      ),
                    ),
                  ),
                ],
              ),
            );
          },
        ),
      ),
    );
  }

  Widget _buildHeader(AppLocalizations l10n) {
    const onColor = PromoGradients.onGradient;
    final navigator = Navigator.of(context);
    return AuthGradientHeader(
      colors: PromoGradients.night,
      onBack: navigator.canPop() ? () => navigator.pop() : null,
      barLabel: l10n.appTitle,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          const SizedBox(
            height: 150,
            child: Center(
              child: AspectRatio(
                aspectRatio: 1.5,
                child: IllustrationScene(
                  main: PromoImages.snowman,
                  mainSize: 104,
                  accents: [
                    SceneAccent(PromoImages.automobile,
                        alignment: Alignment(0.95, 0.85),
                        size: 64,
                        angle: -0.08),
                    SceneAccent(PromoImages.snowflake,
                        alignment: Alignment(-0.9, -0.8), size: 40, angle: 0.2),
                  ],
                ),
              ),
            ),
          ),
          const SizedBox(height: 12),
          Text(
            l10n.login_welcome,
            style: const TextStyle(
              fontSize: 28,
              fontWeight: FontWeight.w800,
              letterSpacing: -0.8,
              height: 1.15,
              color: onColor,
            ),
          ),
          const SizedBox(height: 6),
          Text(
            l10n.login_subtitle,
            style: AppTheme.bodyLarge
                .copyWith(color: onColor.withValues(alpha: 0.82)),
          ),
        ],
      ),
    );
  }

  Widget _buildLoginForm(bool isLoading, AppLocalizations l10n) {
    return Padding(
      padding: EdgeInsets.zero,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          // Champ Email
          _buildTextField(
            controller: _emailController,
            label: l10n.common_email,
            hint: l10n.login_emailHint,
            icon: Icons.email_outlined,
            keyboardType: TextInputType.emailAddress,
            validator: (value) {
              if (value == null || value.isEmpty) {
                return l10n.login_emailRequired;
              }
              if (!RegExp(r'^[\w-\.]+@([\w-]+\.)+[\w-]{2,}$').hasMatch(value)) {
                return l10n.login_emailInvalid;
              }
              return null;
            },
          ),
          const SizedBox(height: 16),

          // Champ Mot de passe
          _buildTextField(
            controller: _passwordController,
            label: l10n.common_password,
            hint: l10n.login_passwordHint,
            icon: Icons.lock_outline_rounded,
            obscureText: _obscurePassword,
            suffixIcon: GestureDetector(
              onTap: () => setState(() => _obscurePassword = !_obscurePassword),
              child: Icon(
                _obscurePassword
                    ? Icons.visibility_outlined
                    : Icons.visibility_off_outlined,
                color: AppTheme.textTertiary,
                size: 20,
              ),
            ),
            validator: (value) {
              if (value == null || value.isEmpty) {
                return l10n.login_passwordRequired;
              }
              return null;
            },
          ),

          const SizedBox(height: 8),

          // Mot de passe oublié
          Align(
            alignment: Alignment.centerRight,
            child: TextButton(
              onPressed: () =>
                  Navigator.of(context).pushNamed(AppRoutes.forgotPassword),
              style: TextButton.styleFrom(
                padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 4),
                minimumSize: Size.zero,
                tapTargetSize: MaterialTapTargetSize.shrinkWrap,
              ),
              child: Text(l10n.login_forgotPassword),
            ),
          ),

          const SizedBox(height: 24),

          // Bouton connexion
          _buildLoginButton(isLoading, l10n),
        ],
      ),
    );
  }

  Widget _buildTextField({
    required TextEditingController controller,
    required String label,
    required String hint,
    required IconData icon,
    TextInputType? keyboardType,
    bool obscureText = false,
    Widget? suffixIcon,
    String? Function(String?)? validator,
  }) {
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Text(label, style: AppTheme.labelMedium),
        const SizedBox(height: 6),
        TextFormField(
          controller: controller,
          keyboardType: keyboardType,
          obscureText: obscureText,
          style: AppTheme.bodyLarge,
          validator: validator,
          decoration: InputDecoration(
            hintText: hint,
            prefixIcon: Icon(icon, size: 20),
            suffixIcon: suffixIcon != null
                ? Padding(
                    padding: const EdgeInsets.only(right: 12),
                    child: suffixIcon,
                  )
                : null,
            suffixIconConstraints:
                const BoxConstraints(minWidth: 0, minHeight: 0),
          ),
        ),
      ],
    );
  }

  Widget _buildLoginButton(bool isLoading, AppLocalizations l10n) {
    return ElevatedButton(
      onPressed: isLoading ? null : _handleLogin,
      child: isLoading
          ? SizedBox(
              width: 22,
              height: 22,
              child: CircularProgressIndicator(
                color: AppTheme.onPrimary,
                strokeWidth: 2.5,
              ),
            )
          : Text(l10n.login_submit),
    );
  }

  Widget _buildSignUpLink(AppLocalizations l10n) {
    return Row(
      mainAxisAlignment: MainAxisAlignment.center,
      children: [
        Text(
          l10n.login_noAccount,
          style: AppTheme.bodyMedium.copyWith(
            color: AppTheme.textSecondary,
          ),
        ),
        TextButton(
          onPressed: () =>
              Navigator.of(context).pushNamed(AppRoutes.accountType),
          child: Text(l10n.login_register),
        ),
      ],
    );
  }
}
