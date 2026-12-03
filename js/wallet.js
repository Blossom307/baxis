/**
 * BAXIS PROTOCOL — MULTI-WALLET CONNECTOR (`wallet.js`)
 * EIP-6963 Multi-Wallet Discovery + Legacy Provider Fallback
 * Live Base Mainnet (Chain ID 8453 / 0x2105) Configuration
 * Powered by Ethers.js v6
 */

(function () {
  'use strict';

  function escapeHtml(value) {
    return String(value ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function safeIconUrl(url) {
    if (typeof url !== 'string') return '';
    const trimmed = url.trim();
    if (trimmed.startsWith('data:image/') || trimmed.startsWith('https://')) {
      return trimmed;
    }
    return '';
  }

  class BaxisWallet {
    constructor() {
      this.provider = null;
      this.signer = null;
      this.userAddress = null;
      this.activeProvider = null;
      this.discoveredProviders = [];
      this.boundProviders = new WeakSet();
      this.preferredRdnsKey = 'baxis_preferred_wallet_rdns';
      this.targetChainId = '0x2105'; // Base Mainnet (8453 in hex)

      this.registerEip6963Discovery();
      this.init();
    }

    registerEip6963Discovery() {
      window.addEventListener('eip6963:announceProvider', (event) => {
        const detail = event?.detail;
        if (!detail || !detail.provider || !detail.info) return;

        const alreadyExists = this.discoveredProviders.some(
          (item) => item.info.uuid === detail.info.uuid || (detail.info.rdns && item.info.rdns === detail.info.rdns)
        );
        if (!alreadyExists) {
          this.discoveredProviders.push(detail);
        }
      });

      window.dispatchEvent(new Event('eip6963:requestProvider'));
    }

    getInjectedProvider() {
      if (this.activeProvider) return this.activeProvider;
      if (this.discoveredProviders.length === 1) return this.discoveredProviders[0].provider;
      if (window.ethereum) return window.ethereum;
      if (window.coinbaseWalletExtension) return window.coinbaseWalletExtension;
      if (window.trustwallet) return window.trustwallet;
      return null;
    }

    attachProviderEvents(ethProvider) {
      if (!ethProvider || typeof ethProvider.on !== 'function' || this.boundProviders.has(ethProvider)) {
        return;
      }

      this.boundProviders.add(ethProvider);

      ethProvider.on('accountsChanged', (accounts) => {
        if (this.activeProvider && ethProvider !== this.activeProvider) return;

        if (accounts && accounts.length > 0) {
          this.userAddress = accounts[0];
          this.updateUIAddress(accounts[0]);
          this.syncWalletToProfile(accounts[0]);
        } else {
          this.userAddress = null;
          this.signer = null;
          this.updateUIAddress(null);
        }
      });

      ethProvider.on('chainChanged', () => {
        if (this.activeProvider && ethProvider !== this.activeProvider) return;
        window.location.reload();
      });
    }

    async syncWalletToProfile(address) {
      if (!address) return;
      const supabase = window.baxisSupabase || window.supabaseClient || (window.supabase?.auth ? window.supabase : null);
      if (!supabase || !supabase.auth) return;

      try {
        const { data } = await supabase.auth.getSession();
        const user = data?.session?.user;
        if (!user) return;

        await supabase
          .from('profiles')
          .upsert({
            id: user.id,
            email: user.email || '',
            wallet_address: address,
            updated_at: new Date().toISOString()
          }, { onConflict: 'id' });
      } catch (err) {
        console.warn('[BaxisWallet] Profile wallet sync warning:', err);
      }
    }

    async init() {
      // Give browser extensions a tick to announce via EIP-6963
      await new Promise((resolve) => setTimeout(resolve, 60));
      window.dispatchEvent(new Event('eip6963:requestProvider'));

      const candidates = [];
      const preferredRdns = localStorage.getItem(this.preferredRdnsKey);

      if (preferredRdns) {
        const preferred = this.discoveredProviders.find((p) => p.info.rdns === preferredRdns);
        if (preferred) candidates.push(preferred.provider);
      }

      this.discoveredProviders.forEach((p) => {
        if (!candidates.includes(p.provider)) candidates.push(p.provider);
      });

      [window.ethereum, window.coinbaseWalletExtension, window.trustwallet].forEach((legacy) => {
        if (legacy && !candidates.includes(legacy)) candidates.push(legacy);
      });

      for (const candidate of candidates) {
        try {
          const accounts = await candidate.request({ method: 'eth_accounts' });
          if (accounts && accounts.length > 0) {
            this.activeProvider = candidate;
            this.attachProviderEvents(candidate);
            this.provider = new ethers.BrowserProvider(candidate);
            this.signer = await this.provider.getSigner();
            this.userAddress = accounts[0];
            this.updateUIAddress(accounts[0]);
            this.syncWalletToProfile(accounts[0]);
            return;
          }
        } catch (e) {
          // Try next candidate silently
        }
      }

      this.updateUIAddress(null);
    }

    async connectWithProvider(ethProvider, info = null) {
      try {
        const accounts = await ethProvider.request({ method: 'eth_requestAccounts' });
        if (!accounts || accounts.length === 0) return null;

        await this.ensureCorrectNetwork(ethProvider);

        this.activeProvider = ethProvider;
        if (info?.rdns) {
          localStorage.setItem(this.preferredRdnsKey, info.rdns);
        }

        this.attachProviderEvents(ethProvider);
        this.provider = new ethers.BrowserProvider(ethProvider);
        this.signer = await this.provider.getSigner();
        this.userAddress = accounts[0];

        this.updateUIAddress(accounts[0]);
        await this.syncWalletToProfile(accounts[0]);
        return this.signer;
      } catch (err) {
        console.error('[BaxisWallet] Connection error:', err);
        if (err.code === -32002) {
          alert('Wallet popup is open. Check your browser extension icon.');
        } else if (err.code !== 4001 && err.message) {
          alert('Wallet Error: ' + err.message);
        }
        return null;
      }
    }

    /**
     * Primary Wallet Connection Handler (Supports multiple extensions via EIP-6963)
     */
    async connectWallet() {
      window.dispatchEvent(new Event('eip6963:requestProvider'));

      // If user already has an active connected provider, reuse it without re-prompting picker
      if (this.activeProvider) {
        try {
          const existing = await this.activeProvider.request({ method: 'eth_accounts' });
          if (existing && existing.length > 0) {
            return await this.connectWithProvider(this.activeProvider);
          }
        } catch {
          this.activeProvider = null;
        }
      }

      // Multiple browser wallet extensions detected -> let user pick
      if (this.discoveredProviders.length > 1) {
        const chosen = await this.showWalletPickerModal();
        if (!chosen) return null;
        return await this.connectWithProvider(chosen.provider, chosen.info);
      }

      // Exactly 1 EIP-6963 wallet detected -> connect directly
      if (this.discoveredProviders.length === 1) {
        const single = this.discoveredProviders[0];
        return await this.connectWithProvider(single.provider, single.info);
      }

      // Fallback to legacy injected objects (window.ethereum / Coinbase / Trust)
      const legacyProvider = this.getInjectedProvider();
      if (legacyProvider) {
        return await this.connectWithProvider(legacyProvider);
      }

      // Mobile Safari/Chrome without extension -> Show Mobile App Selector Modal
      const isMobile = /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/i.test(navigator.userAgent);
      if (isMobile) {
        this.showMobileWalletModal();
        return null;
      }

      alert('Web3 wallet not detected. Please install MetaMask, Trust Wallet, or Coinbase Wallet extension.');
      return null;
    }

    showWalletPickerModal() {
      return new Promise((resolve) => {
        let modal = document.getElementById('baxis-wallet-picker-modal');
        if (modal) modal.remove();

        modal = document.createElement('div');
        modal.id = 'baxis-wallet-picker-modal';
        modal.style.cssText = `
          position: fixed; top: 0; left: 0; width: 100vw; height: 100vh;
          background: rgba(0,0,0,0.85); backdrop-filter: blur(8px);
          z-index: 10000; display: flex; align-items: center; justify-content: center; padding: 16px;
        `;

        const buttonsHtml = this.discoveredProviders.map((entry, idx) => {
          const name = escapeHtml(entry.info.name || 'Browser Wallet');
          const iconSrc = safeIconUrl(entry.info.icon);
          const iconHtml = iconSrc
            ? `<img src="${escapeHtml(iconSrc)}" alt="" width="24" height="24" style="border-radius: 6px; object-fit: contain;">`
            : `<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="#38BDF8" stroke-width="2"><path d="M20 12V8H6a2 2 0 0 1-2-2c0-1.1.9-2 2-2h12v4"/><path d="M4 6v12c0 1.1.9 2 2 2h14v-4"/><path d="M18 12a2 2 0 0 0-2 2c0 1.1.9 2 2 2h4v-4h-4z"/></svg>`;

          return `
            <button type="button" class="baxis-wallet-choice" data-idx="${idx}" style="background: #171717; border: 1px solid #2A2A2A; color: #FFFFFF; padding: 12px 14px; border-radius: 10px; font-weight: 600; font-size: 14px; cursor: pointer; display: flex; align-items: center; justify-content: space-between; width: 100%; text-align: left;">
              <span style="display: inline-flex; align-items: center; gap: 10px;">
                ${iconHtml}
                <span>${name}</span>
              </span>
              <span style="color: #38BDF8; font-size: 12px;">Connect</span>
            </button>
          `;
        }).join('');

        modal.innerHTML = `
          <div style="background: #111111; border: 1px solid #2A2A2A; border-radius: 16px; padding: 24px; max-width: 400px; width: 100%; text-align: center; color: #FFFFFF; box-shadow: 0 16px 40px rgba(0,0,0,0.8);">
            <h3 style="font-size: 16px; font-weight: 800; margin-bottom: 6px;">Select Browser Wallet</h3>
            <p style="font-size: 12px; color: #A0A0A0; margin-bottom: 18px; line-height: 1.5;">
              Multiple wallets were detected on your browser. Choose which wallet to connect on Base:
            </p>
            <div style="display: flex; flex-direction: column; gap: 10px; margin-bottom: 16px;">
              ${buttonsHtml}
            </div>
            <button type="button" id="btn-cancel-wallet-picker" style="background: none; border: none; color: #6B6B6B; font-size: 13px; cursor: pointer; text-decoration: underline;">
              Cancel
            </button>
          </div>
        `;

        document.body.appendChild(modal);

        const cleanup = (result) => {
          modal.remove();
          resolve(result);
        };

        modal.querySelectorAll('.baxis-wallet-choice').forEach((btn) => {
          btn.addEventListener('click', () => {
            const idx = parseInt(btn.dataset.idx, 10);
            cleanup(this.discoveredProviders[idx] || null);
          });
        });

        const cancelBtn = document.getElementById('btn-cancel-wallet-picker');
        if (cancelBtn) cancelBtn.addEventListener('click', () => cleanup(null));

        modal.addEventListener('click', (e) => {
          if (e.target === modal) cleanup(null);
        });
      });
    }

    /**
     * Ensures Base Mainnet Network (0x2105 / 8453)
     */
    async ensureCorrectNetwork(ethProvider) {
      const currentChainId = await ethProvider.request({ method: 'eth_chainId' });
      if (currentChainId !== this.targetChainId) {
        try {
          await ethProvider.request({
            method: 'wallet_switchEthereumChain',
            params: [{ chainId: this.targetChainId }]
          });
        } catch (switchError) {
          if (switchError.code === 4902) {
            await ethProvider.request({
              method: 'wallet_addEthereumChain',
              params: [{
                chainId: '0x2105',
                chainName: 'Base Mainnet',
                nativeCurrency: { name: 'ETH', symbol: 'ETH', decimals: 18 },
                rpcUrls: ['https://mainnet.base.org', 'https://developer-access-mainnet.base.org'],
                blockExplorerUrls: ['https://basescan.org']
              }]
            });
          } else {
            const verifyChainId = await ethProvider.request({ method: 'eth_chainId' });
            if (verifyChainId !== this.targetChainId) {
              throw switchError;
            }
          }
        }
      }
    }

    /**
     * Mobile Deep-Link Selector Modal
     */
    showMobileWalletModal() {
      const fullTargetUrl = encodeURIComponent(window.location.href);
      const cleanUrl = window.location.href.replace(/^https?:\/\//, '');

      const metaMaskLink = `https://metamask.app.link/dapp/${cleanUrl}`;
      const coinbaseLink = `https://go.cb-w.com/dapp?cb_url=${fullTargetUrl}`;
      const trustLink = `https://link.trustwallet.com/open_url?coin_id=60&url=${fullTargetUrl}`;

      let modal = document.getElementById('baxis-mobile-wallet-modal');
      if (modal) modal.remove();

      modal = document.createElement('div');
      modal.id = 'baxis-mobile-wallet-modal';
      modal.style.cssText = `
        position: fixed; top: 0; left: 0; width: 100vw; height: 100vh;
        background: rgba(0,0,0,0.85); backdrop-filter: blur(8px);
        z-index: 10000; display: flex; align-items: center; justify-content: center; padding: 16px;
      `;

      modal.innerHTML = `
        <div style="background: #111111; border: 1px solid #2A2A2A; border-radius: 16px; padding: 24px; max-width: 400px; width: 100%; text-align: center; color: #FFFFFF; box-shadow: 0 16px 40px rgba(0,0,0,0.8);">
          <h3 style="font-size: 16px; font-weight: 800; margin-bottom: 6px;">Connect Mobile Wallet</h3>
          <p style="font-size: 12px; color: #A0A0A0; margin-bottom: 20px; line-height: 1.5;">
            Select your Web3 wallet app to open this vault directly inside its dApp browser:
          </p>

          <div style="display: flex; flex-direction: column; gap: 10px; margin-bottom: 16px;">
            <a href="${metaMaskLink}" target="_blank" style="background: #171717; border: 1px solid #2A2A2A; color: #FFFFFF; padding: 12px; border-radius: 8px; font-weight: 600; font-size: 13px; text-decoration: none; display: flex; align-items: center; justify-content: space-between;">
              <span>MetaMask App</span>
              <span style="color: #38BDF8;">Open</span>
            </a>
            <a href="${coinbaseLink}" target="_blank" style="background: #171717; border: 1px solid #2A2A2A; color: #FFFFFF; padding: 12px; border-radius: 8px; font-weight: 600; font-size: 13px; text-decoration: none; display: flex; align-items: center; justify-content: space-between;">
              <span>Coinbase Wallet</span>
              <span style="color: #38BDF8;">Open</span>
            </a>
            <a href="${trustLink}" target="_blank" style="background: #171717; border: 1px solid #2A2A2A; color: #FFFFFF; padding: 12px; border-radius: 8px; font-weight: 600; font-size: 13px; text-decoration: none; display: flex; align-items: center; justify-content: space-between;">
              <span>Trust Wallet</span>
              <span style="color: #38BDF8;">Open</span>
            </a>
          </div>

          <button type="button" id="btn-close-wallet-modal" style="background: none; border: none; color: #6B6B6B; font-size: 13px; cursor: pointer; text-decoration: underline;">
            Cancel
          </button>
        </div>
      `;

      document.body.appendChild(modal);

      const closeBtn = document.getElementById('btn-close-wallet-modal');
      if (closeBtn) {
        closeBtn.addEventListener('click', () => modal.remove());
      }
    }

    /**
     * Updates Wallet UI elements (DOES NOT OVERWRITE USER ACCOUNT NAMES)
     */
    updateUIAddress(address) {
      const formatted = address ? `${address.substring(0, 6)}...${address.substring(address.length - 4)}` : null;

      document.querySelectorAll('.prof-address, #display-wallet-address').forEach((el) => {
        if (el) el.textContent = formatted || 'Not Connected';
      });

      const walletTag = document.getElementById('wallet-status-tag');
      if (walletTag) {
        if (address) {
          walletTag.textContent = 'Connected';
          walletTag.className = 'wallet-tag active';
        } else {
          walletTag.textContent = 'Disconnected';
          walletTag.className = 'wallet-tag';
        }
      }

      const profileAddrCode = document.getElementById('profile-address-code');
      if (profileAddrCode) {
        profileAddrCode.textContent = address 
          ? `${formatted} • Base Network Connected` 
          : 'Wallet Not Connected';
      }

      document.querySelectorAll('.user-status').forEach((el) => {
        if (address) {
          el.innerHTML = '<span class="status-dot green"></span> Wallet Connected';
        } else {
          el.innerHTML = '<span class="status-dot"></span> Base Network';
        }
      });
    }
  }

  window.baxisWallet = new BaxisWallet();

})();