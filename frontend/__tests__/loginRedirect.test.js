import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import { useAuth } from '../components/AuthContext';
import Login from '../pages/account/login';

// Mock the auth context so login() resolves successfully without a network call.
jest.mock('../components/AuthContext', () => ({
  useAuth: jest.fn(),
}));

// Mock the router so we can control ?returnUrl and observe where the user is sent.
const mockPush = jest.fn();
let mockQuery = {};
jest.mock('next/router', () => ({
  useRouter: () => ({
    query: mockQuery,
    asPath: '/account/login',
    push: mockPush,
  }),
}));

const renderLogin = () => {
  useAuth.mockReturnValue({
    login: jest.fn().mockResolvedValue({ success: true }),
  });
  render(<Login />);
  fireEvent.change(screen.getByLabelText('Email address'), {
    target: { value: 'user@example.com' },
  });
  fireEvent.change(screen.getByLabelText('Password'), {
    target: { value: 'correct horse battery staple' },
  });
  fireEvent.click(screen.getByRole('button', { name: /sign in/i }));
};

describe('Login post-authentication redirect', () => {
  beforeEach(() => {
    mockPush.mockClear();
  });

  it('falls back to "/" when returnUrl is missing', async () => {
    mockQuery = {};
    renderLogin();
    await screen.findByRole('button', { name: /sign in/i });
    expect(mockPush).toHaveBeenCalledWith('/');
  });

  it('follows a safe relative returnUrl', async () => {
    mockQuery = { returnUrl: '/account' };
    renderLogin();
    await screen.findByRole('button', { name: /sign in/i });
    expect(mockPush).toHaveBeenCalledWith('/account');
  });

  it('does not redirect to a protocol-relative external URL', async () => {
    mockQuery = { returnUrl: '//evil.example' };
    renderLogin();
    await screen.findByRole('button', { name: /sign in/i });
    expect(mockPush).toHaveBeenCalledWith('/');
    expect(mockPush).not.toHaveBeenCalledWith('//evil.example');
  });

  it('does not redirect to an absolute external URL', async () => {
    mockQuery = { returnUrl: 'https://evil.example' };
    renderLogin();
    await screen.findByRole('button', { name: /sign in/i });
    expect(mockPush).toHaveBeenCalledWith('/');
    expect(mockPush).not.toHaveBeenCalledWith('https://evil.example');
  });

  it('does not redirect when returnUrl is an array (repeated query param)', async () => {
    mockQuery = { returnUrl: ['/account', '//evil.example'] };
    renderLogin();
    await screen.findByRole('button', { name: /sign in/i });
    expect(mockPush).toHaveBeenCalledWith('/');
  });
});
