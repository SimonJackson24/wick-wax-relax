import { useState } from 'react';
import { useRouter } from 'next/router';
import {
  Typography,
  TextField,
  Button,
  Box,
  Alert,
  Paper,
  useTheme,
  Link as MuiLink,
  Divider,
  IconButton,
  InputAdornment,
  Checkbox,
  FormControlLabel
} from '@mui/material';
import { motion } from 'framer-motion';
import Link from 'next/link';
import {
  Visibility,
  VisibilityOff,
  Email as EmailIcon,
  Lock as LockIcon,
  Spa as SpaIcon
} from '@mui/icons-material';
import { useAuth } from '../../components/AuthContext';
import MfaChallenge from '../../components/MfaChallenge';

// Only follow redirect targets that are relative paths: values like
// '//evil.example' or 'https://evil.example' would send the freshly
// authenticated user to an external site. Same check as pages/account/login.js.
const isSafeRedirect = (value) =>
  typeof value === 'string' && /^\/(?!\/)/.test(value);

export default function Login() {
  const theme = useTheme();
  const router = useRouter();
  const { login } = useAuth();
  const [formData, setFormData] = useState({
    email: '',
    password: '',
    rememberMe: false
  });
  const [errors, setErrors] = useState({});
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [message, setMessage] = useState('');
  const [showPassword, setShowPassword] = useState(false);

  // MFA challenge state. When non-null, the user has submitted their
  // password and must complete TOTP to actually log in.
  const [mfaChallenge, setMfaChallenge] = useState(null);

  const handleChange = (e) => {
    const { name, value, checked, type } = e.target;
    setFormData(prev => ({
      ...prev,
      [name]: type === 'checkbox' ? checked : value
    }));
    // Clear error when user starts typing
    if (errors[name]) {
      setErrors(prev => ({
        ...prev,
        [name]: ''
      }));
    }
  };

  const handleTogglePasswordVisibility = () => {
    setShowPassword(!showPassword);
  };

  const validateForm = () => {
    const newErrors = {};

    if (!formData.email) {
      newErrors.email = 'Email is required';
    } else if (!/\S+@\S+\.\S+/.test(formData.email)) {
      newErrors.email = 'Please enter a valid email address';
    }

    if (!formData.password) {
      newErrors.password = 'Password is required';
    } else if (formData.password.length < 6) {
      newErrors.password = 'Password must be at least 6 characters';
    }

    setErrors(newErrors);
    return Object.keys(newErrors).length === 0;
  };

  const handleSubmit = async (e) => {
    e.preventDefault();

    if (!validateForm()) {
      return;
    }

    setIsSubmitting(true);
    setMessage('');

    try {
      const response = await login(formData.email, formData.password);

      if (response.success) {
        setMessage('Login successful! Redirecting...');

        // Check if user is admin
        const isAdmin = response.user.isAdmin === true || response.user.isAdmin === 1;

        // Determine redirect URL based on user role and query params
        let redirectTo;

        if (isAdmin) {
          const adminRedirect = router.query.redirect;
          if (isSafeRedirect(adminRedirect) && adminRedirect.startsWith('/admin')) {
            redirectTo = adminRedirect;
          } else {
            redirectTo = '/admin';
          }
        } else {
          const userRedirect = router.query.redirect;
          if (isSafeRedirect(userRedirect)) {
            redirectTo = userRedirect;
          } else {
            redirectTo = '/account/profile';
          }
        }

        setTimeout(() => {
          router.push(redirectTo);
        }, 1000);
        return;
      }

      if (response.requiresMfa) {
        // Switch the page over to the MFA challenge. The login() call has
        // already stored the mfaToken in an httpOnly cookie and returned
        // it in the body. The MfaChallenge component will call
        // /api/auth/mfa/verify (or /enroll-verify) with the token and the
        // 6-digit code.
        setMfaChallenge({
          mfaToken: response.mfaToken,
          requiresEnrollment: !!response.requiresEnrollment,
        });
        setMessage('');
        return;
      }

      setMessage(response.error || 'Login failed. Please check your credentials and try again.');
    } catch (error) {
      console.error('Login error:', error);
      setMessage('Login failed. Please check your credentials and try again.');
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleMfaSuccess = () => {
    // The AuthContext has already updated `user`. We can read it from the
    // auth context, but the easier thing here is to just route based on
    // the form data and known conventions.
    const isAdmin = true; // by construction — only admins hit the MFA flow
    setMessage('Login successful! Redirecting...');
    setMfaChallenge(null);
    setTimeout(() => {
      const adminRedirect = router.query.redirect;
      if (isSafeRedirect(adminRedirect) && adminRedirect.startsWith('/admin')) {
        router.push(adminRedirect);
      } else {
        router.push(isAdmin ? '/admin' : '/account/profile');
      }
    }, 600);
  };

  const handleMfaCancel = () => {
    // User backed out. Clear the challenge so they return to the
    // credentials form. The server-side mfaToken cookie remains valid
    // for its 5-minute TTL — that's fine, it does nothing without the
    // accompanying mfaToken in the request body.
    setMfaChallenge(null);
    setFormData((f) => ({ ...f, password: '' }));
    setMessage('MFA challenge cancelled. You can try again.');
  };

  // When in MFA challenge mode, swap the entire right-hand panel for the
  // MfaChallenge component. The brand panel on the left stays put.
  if (mfaChallenge) {
    return (
      <Box
        sx={{
          minHeight: '100vh',
          display: 'flex',
          flexDirection: { xs: 'column', md: 'row' },
          background: `linear-gradient(135deg, ${theme.palette.primary.light} 0%, ${theme.palette.secondary.light} 100%)`,
        }}
      >
        {/* Left side - Branding (re-used) */}
        <Box
          sx={{
            flex: { md: 1 },
            display: { xs: 'none', md: 'flex' },
            flexDirection: 'column',
            justifyContent: 'center',
            alignItems: 'center',
            p: 4,
            color: 'white',
            position: 'relative',
            overflow: 'hidden',
          }}
        >
          <motion.div
            initial={{ opacity: 0, scale: 0.9 }}
            animate={{ opacity: 1, scale: 1 }}
            transition={{ duration: 0.5 }}
            style={{ textAlign: 'center', zIndex: 2 }}
          >
            <Box sx={{ mb: 3 }}>
              <SpaIcon sx={{ fontSize: 80, color: 'white' }} />
            </Box>
            <Typography variant="h2" component="h1" gutterBottom sx={{ fontWeight: 700 }}>
              Wick Wax & Relax
            </Typography>
            <Typography variant="h5" sx={{ mb: 2, fontWeight: 300 }}>
              Admin sign-in
            </Typography>
            <Typography variant="body1" sx={{ maxWidth: 400, mx: 'auto', opacity: 0.9 }}>
              Admin accounts require a one-time code from your
              authenticator app in addition to your password. This protects
              customer data if your password is ever compromised.
            </Typography>
          </motion.div>
        </Box>

        {/* Right side - MFA challenge */}
        <Box
          sx={{
            flex: { md: 1 },
            display: 'flex',
            justifyContent: 'center',
            alignItems: 'center',
            p: 4,
            bgcolor: { xs: 'transparent', md: 'rgba(255,255,255,0.9)' },
          }}
        >
          <motion.div
            initial={{ opacity: 0, y: 20 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.4 }}
            style={{ width: '100%', maxWidth: 480, display: 'flex', justifyContent: 'center' }}
          >
            <MfaChallenge
              mfaToken={mfaChallenge.mfaToken}
              requiresEnrollment={mfaChallenge.requiresEnrollment}
              onSuccess={handleMfaSuccess}
              onCancel={handleMfaCancel}
            />
          </motion.div>
        </Box>
      </Box>
    );
  }

  return (
    <Box
      sx={{
        minHeight: '100vh',
        display: 'flex',
        flexDirection: { xs: 'column', md: 'row' },
        background: `linear-gradient(135deg, ${theme.palette.primary.light} 0%, ${theme.palette.secondary.light} 100%)`,
      }}
    >
      {/* Left side - Branding */}
      <Box
        sx={{
          flex: { md: 1 },
          display: { xs: 'none', md: 'flex' },
          flexDirection: 'column',
          justifyContent: 'center',
          alignItems: 'center',
          p: 4,
          color: 'white',
          position: 'relative',
          overflow: 'hidden',
        }}
      >
        <motion.div
          initial={{ opacity: 0, scale: 0.9 }}
          animate={{ opacity: 1, scale: 1 }}
          transition={{ duration: 0.5 }}
          sx={{ textAlign: 'center', zIndex: 2 }}
        >
          <Box sx={{ mb: 3 }}>
            <SpaIcon sx={{ fontSize: 80, color: 'white' }} />
          </Box>
          <Typography variant="h2" component="h1" gutterBottom sx={{ fontWeight: 700 }}>
            Wick Wax & Relax
          </Typography>
          <Typography variant="h5" sx={{ mb: 2, fontWeight: 300 }}>
            Premium Scented Experiences
          </Typography>
          <Typography variant="body1" sx={{ maxWidth: 400, mx: 'auto', opacity: 0.9 }}>
            Discover our collection of handcrafted candles, wax melts, and bath products designed to transform your space into a sanctuary of relaxation.
          </Typography>
        </motion.div>
        
        {/* Decorative elements */}
        <Box sx={{ position: 'absolute', bottom: 20, left: 20, opacity: 0.3 }}>
          <Box sx={{ width: 100, height: 100, borderRadius: '50%', bgcolor: 'rgba(255,255,255,0.2)' }} />
        </Box>
        <Box sx={{ position: 'absolute', top: 40, right: 30, opacity: 0.2 }}>
          <Box sx={{ width: 60, height: 60, borderRadius: '50%', bgcolor: 'rgba(255,255,255,0.2)' }} />
        </Box>
      </Box>

      {/* Right side - Login Form */}
      <Box
        sx={{
          flex: { md: 1 },
          display: 'flex',
          justifyContent: 'center',
          alignItems: 'center',
          p: 4,
          bgcolor: { xs: 'transparent', md: 'rgba(255,255,255,0.9)' },
        }}
      >
        <motion.div
          initial={{ opacity: 0, y: 20 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.5 }}
          sx={{ width: '100%', maxWidth: 450 }}
        >
          {/* Mobile Logo */}
          <Box sx={{ display: { xs: 'flex', md: 'none' }, justifyContent: 'center', mb: 3 }}>
            <SpaIcon sx={{ fontSize: 60, color: theme.palette.primary.main }} />
          </Box>

          <Paper
            elevation={8}
            sx={{
              p: 4,
              borderRadius: 2,
              boxShadow: '0 10px 30px rgba(0,0,0,0.1)',
            }}
          >
            {/* Header */}
            <Box sx={{ textAlign: 'center', mb: 4 }}>
              <Typography
                variant="h4"
                component="h1"
                sx={{
                  fontWeight: 700,
                  mb: 1,
                  color: theme.palette.primary.dark,
                }}
              >
                Sign In
              </Typography>
              <Typography variant="body1" color="text.secondary">
                Welcome back to Wick Wax & Relax
              </Typography>
            </Box>

            {/* Message */}
            {message && (
              <Alert
                severity={message.includes('successful') ? 'success' : 'error'}
                sx={{
                  mb: 3,
                  borderRadius: 1,
                }}
              >
                {message}
              </Alert>
            )}

            {/* Form */}
            <Box component="form" onSubmit={handleSubmit}>
              <TextField
                fullWidth
                label="Email Address"
                name="email"
                type="email"
                value={formData.email}
                onChange={handleChange}
                error={!!errors.email}
                helperText={errors.email}
                sx={{ mb: 3 }}
                InputProps={{
                  startAdornment: (
                    <InputAdornment position="start">
                      <EmailIcon color="action" />
                    </InputAdornment>
                  ),
                }}
                disabled={isSubmitting}
                aria-label="Email Address"
                aria-describedby="email-helper-text"
              />

              <TextField
                fullWidth
                label="Password"
                name="password"
                type={showPassword ? 'text' : 'password'}
                value={formData.password}
                onChange={handleChange}
                error={!!errors.password}
                helperText={errors.password}
                sx={{ mb: 2 }}
                InputProps={{
                  startAdornment: (
                    <InputAdornment position="start">
                      <LockIcon color="action" />
                    </InputAdornment>
                  ),
                  endAdornment: (
                    <InputAdornment position="end">
                      <IconButton
                        aria-label="toggle password visibility"
                        onClick={handleTogglePasswordVisibility}
                        edge="end"
                      >
                        {showPassword ? <VisibilityOff /> : <Visibility />}
                      </IconButton>
                    </InputAdornment>
                  ),
                }}
                disabled={isSubmitting}
                aria-label="Password"
                aria-describedby="password-helper-text"
              />

              <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', mb: 3 }}>
                <FormControlLabel
                  control={
                    <Checkbox
                      name="rememberMe"
                      checked={formData.rememberMe}
                      onChange={handleChange}
                      color="primary"
                    />
                  }
                  label="Remember me"
                />
                <MuiLink
                  component={Link}
                  href="/auth/forgot-password"
                  sx={{
                    color: theme.palette.primary.main,
                    textDecoration: 'none',
                    fontWeight: 500,
                    '&:hover': {
                      textDecoration: 'underline',
                    }
                  }}
                >
                  Forgot password?
                </MuiLink>
              </Box>

              <Button
                type="submit"
                fullWidth
                variant="contained"
                disabled={isSubmitting}
                sx={{
                  py: 1.5,
                  mb: 3,
                  borderRadius: 1,
                  background: `linear-gradient(45deg, ${theme.palette.primary.main} 30%, ${theme.palette.primary.dark} 90%)`,
                  fontWeight: 600,
                  fontSize: '1rem',
                  boxShadow: '0 4px 10px rgba(0,0,0,0.2)',
                  '&:hover': {
                    boxShadow: '0 6px 12px rgba(0,0,0,0.3)',
                  },
                  '&:disabled': {
                    background: theme.palette.grey[300],
                    color: theme.palette.text.disabled,
                  }
                }}
              >
                {isSubmitting ? 'Signing In...' : 'Sign In'}
              </Button>
            </Box>

            <Divider sx={{ mb: 2 }} />

            {/* Links */}
            <Box sx={{ textAlign: 'center' }}>
              <Typography variant="body2" color="text.secondary">
                Don't have an account?{' '}
                <MuiLink
                  component={Link}
                  href="/auth/signup"
                  sx={{
                    color: theme.palette.primary.main,
                    textDecoration: 'none',
                    fontWeight: 600,
                    '&:hover': {
                      textDecoration: 'underline',
                    }
                  }}
                >
                  Create Account
                </MuiLink>
              </Typography>
            </Box>
          </Paper>
        </motion.div>
      </Box>
    </Box>
  );
}