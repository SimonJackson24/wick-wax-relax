import React from 'react';
import { render, screen } from '@testing-library/react';
import { useAuth } from '../components/AuthContext';
import AdminProtectedRoute from '../components/AdminProtectedRoute';

// Mock the auth context and router so the component can be rendered in isolation.
// jest.mock is hoisted above the imports, so the mocked useAuth is what gets imported.
jest.mock('../components/AuthContext', () => ({
  useAuth: jest.fn(),
}));

jest.mock('next/router', () => ({
  useRouter: jest.fn(() => ({
    push: jest.fn(),
    asPath: '/admin',
  })),
}));

const SECRET_EMAIL = 'owner-private@example.com';
const SECRET_TOKEN = 'session-token-abc123';

const renderWithUser = (user) => {
  useAuth.mockReturnValue({
    user,
    loading: false,
    isAuthenticated: true,
  });
  return render(
    <AdminProtectedRoute>
      <div>Admin content</div>
    </AdminProtectedRoute>
  );
};

describe('AdminProtectedRoute', () => {
  it('shows a generic access-denied message to a signed-in non-admin', () => {
    renderWithUser({ id: 7, email: SECRET_EMAIL, is_admin: 0 });
    expect(screen.getByText('Access Denied')).toBeInTheDocument();
    expect(screen.getByText(/You don't have permission to access this page/)).toBeInTheDocument();
  });

  it('never renders user data in the access-denied page', () => {
    const { container } = renderWithUser({
      id: 7,
      email: SECRET_EMAIL,
      session_token: SECRET_TOKEN,
      is_admin: 0,
    });
    const text = container.textContent;
    expect(text).not.toContain(SECRET_EMAIL);
    expect(text).not.toContain(SECRET_TOKEN);
    expect(text).not.toContain('Debug info');
    expect(text).not.toContain('"id"');
  });

  it('does not log the user object to the console', () => {
    const logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
    renderWithUser({ id: 7, email: SECRET_EMAIL, is_admin: 0 });
    const logged = logSpy.mock.calls.map((args) => JSON.stringify(args)).join('\n');
    expect(logged).not.toContain(SECRET_EMAIL);
    logSpy.mockRestore();
  });

  it('renders children for an admin', () => {
    renderWithUser({ id: 1, email: SECRET_EMAIL, is_admin: 1 });
    expect(screen.getByText('Admin content')).toBeInTheDocument();
    expect(screen.queryByText('Access Denied')).not.toBeInTheDocument();
  });
});
