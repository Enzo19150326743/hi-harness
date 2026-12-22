using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Windows.Controls.Primitives;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Documents;
using System.Windows.Input;
using System.Windows.Interop;
using System.Windows.Media;
using System.Windows.Media.Imaging;
using System.Windows.Threading;
using Forms = System.Windows.Forms;

namespace HH.Desktop.Windows;

internal sealed partial class CompanionWindow : Window
{
    private static readonly Brush PanelInk = new SolidColorBrush(Color.FromRgb(43, 54, 71));
    private static readonly Brush PanelMuted = new SolidColorBrush(Color.FromRgb(122, 130, 143));
    private static readonly Brush PanelLine = new SolidColorBrush(Color.FromArgb(20, 43, 54, 71));
    private static readonly Brush PanelWhite = new SolidColorBrush(Color.FromArgb(217, 255, 255, 255));
    private readonly System.Windows.Controls.Image sprite = new() { IsHitTestVisible = false };
    private readonly ScaleTransform pointerScale = new(1, 1);
    private readonly TextBlock badge = new() { Foreground = Brushes.White, Margin = new Thickness(4,0,4,0) };
    private readonly Border counter;
    private readonly DispatcherTimer animation = new();
    private readonly DispatcherTimer hoverExit = new() { Interval = TimeSpan.FromMilliseconds(250) };
    private bool pointerInside;
    private readonly string preference;
    private readonly DesktopWindow main;
    private readonly WindowsPets pets;
    private readonly TextBlock label = new() { TextTrimming = TextTrimming.CharacterEllipsis };
    private readonly System.Windows.Shapes.Ellipse labelDot = new() {
        Width = 5, Height = 5, Margin = new Thickness(0, 0, 5, 0), VerticalAlignment = VerticalAlignment.Center
    };
    private readonly Border labelPill;
    private readonly Popup panel = new() { Placement = PlacementMode.Top, StaysOpen = false, AllowsTransparency = true };
    private readonly StackPanel rows = new();
    private sealed record ApprovalRow(PetApproval Approval, TextBlock Caption, Button Allow, TextBlock Status);
    private readonly List<ApprovalRow> approvalRows = new();
    private CancellationTokenSource? lookup;
    private bool covered;
    internal bool Reading => panel.IsOpen;
    private HwndSource? panelSource;
    private JsonElement? snapshot;
    private PetAppearance? appearance;
    private PetAppearance.Frame[] clip = Array.Empty<PetAppearance.Frame>();
    private System.Drawing.Point press, lastClick;
    private long? lastClickAt;
    private RectI initial;
    private sealed record Position(int X, int Y);
    private string state = "idle";
    private int index;
    private bool dragging;
    private BitmapSource? lookFrame;
    private IntPtr handle;
    private Position? saved;

    [DllImport("user32.dll")] private static extern bool SetWindowPos(IntPtr hwnd, IntPtr after, int x, int y, int cx, int cy, uint flags);
    [DllImport("user32.dll")] private static extern IntPtr GetWindow(IntPtr hwnd, uint command);
    [DllImport("user32.dll")] private static extern IntPtr WindowFromPoint(System.Drawing.Point point);
    [DllImport("user32.dll")] private static extern IntPtr GetAncestor(IntPtr hwnd, uint flags);
    [DllImport("user32.dll")] private static extern bool GetWindowRect(IntPtr hwnd, out RectI bounds);
    [StructLayout(LayoutKind.Sequential)] private struct RectI { public int Left, Top, Right, Bottom; }

    internal CompanionWindow(string data, DesktopWindow main, WindowsPets pets)
    {
        this.main = main;
        this.pets = pets;
        preference = Path.Combine(data, "pet-position.json");
        if (File.Exists(preference))
        {
            try { saved = JsonSerializer.Deserialize<Position>(File.ReadAllBytes(preference)); }
            catch (JsonException) { /* Reposition an unreadable preference within the current work area. */ }
        }
        Width = Height = 104;
        WindowStyle = WindowStyle.None; AllowsTransparency = true; Background = Brushes.Transparent;
        ResizeMode = ResizeMode.NoResize; ShowInTaskbar = false; ShowActivated = false; Focusable = false; Topmost = true;
        Title = main.PetText("pet.title");
        counter = new Border { Child = badge, Background = Brushes.IndianRed, CornerRadius = new CornerRadius(8),
            HorizontalAlignment = HorizontalAlignment.Right, VerticalAlignment = VerticalAlignment.Top, Visibility = Visibility.Collapsed };
        // Layered windows pass fully transparent pixels to the window underneath.
        var grid = new Grid { Background = new SolidColorBrush(Color.FromArgb(1, 0, 0, 0)) };
        grid.Cursor = Cursors.Hand;
        sprite.RenderTransformOrigin = new Point(0.5, 0.5);
        sprite.RenderTransform = pointerScale;
        grid.RowDefinitions.Add(new RowDefinition());
        grid.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });
        var labelContent = new StackPanel { Orientation = Orientation.Horizontal };
        label.Foreground = PanelInk;
        label.FontWeight = FontWeights.Medium;
        labelContent.Children.Add(labelDot);
        labelContent.Children.Add(label);
        labelPill = new Border { Child = labelContent, Background = PanelWhite, CornerRadius = new CornerRadius(12),
            Padding = new Thickness(9, 4, 9, 4), HorizontalAlignment = HorizontalAlignment.Center };
        Grid.SetRow(labelPill, 1);
        grid.Children.Add(sprite); grid.Children.Add(counter); grid.Children.Add(labelPill);
        Content = grid;
        grid.ContextMenu = PetMenu();
        panel.PlacementTarget = grid;
        panel.Child = BuildPanel();
        panel.VerticalOffset = -8;
        MouseEnter += (_, e) => {
            hoverExit.Stop();
            pointerInside = true;
            RefreshLabel();
            FollowPointer(e.GetPosition(sprite));
        };
        MouseLeave += (_, _) => hoverExit.Start();
        hoverExit.Tick += (_, _) => {
            hoverExit.Stop();
            pointerInside = false;
            RefreshLabel();
            ResetPointer();
        };
        pets.Changed += RefreshAppearance;
        pets.AttentionChanged += Update;
        pets.ApprovalChanged += RefreshApprovals;
        RefreshAppearance();
        Update(pets.Attention);
        SourceInitialized += (_, _) => {
            handle = new WindowInteropHelper(this).Handle;
            HwndSource.FromHwnd(handle).AddHook(MouseActivate);
            Place();
        };
        DpiChanged += (_, _) => { if (!dragging) Dispatcher.BeginInvoke(Place); };
        panel.Opened += (_, _) => {
            panelSource = PresentationSource.FromVisual(panel.Child) as HwndSource;
            panelSource?.AddHook(PanelMouse);
            RefreshLabel();
        };
        panel.Closed += (_, _) => {
            if (panelSource is { IsDisposed: false }) panelSource.RemoveHook(PanelMouse);
            panelSource = null;
            ClearPanel();
            lastClickAt = null;
            RefreshLabel();
        };
        IsVisibleChanged += (_, _) => Restart();
        animation.Tick += (_, _) => Advance();
        SystemParameters.StaticPropertyChanged += SettingsChanged;
        // A press only becomes a click when it ends without dragging.
        grid.MouseLeftButtonDown += (_, e) => {
            if (!GetWindowRect(handle, out initial)) return;
            e.Handled = true;
            press = Forms.Cursor.Position;
            dragging = false;
            grid.CaptureMouse();
            ResetPointer();
        };
        grid.MouseMove += (_, e) => {
            if (!grid.IsMouseCaptured) { FollowPointer(e.GetPosition(sprite)); return; }
            var cursor = Forms.Cursor.Position;
            int dx = cursor.X - press.X, dy = cursor.Y - press.Y;
            if (!dragging && Math.Abs(dx) < Forms.SystemInformation.DragSize.Width / 2 &&
                Math.Abs(dy) < Forms.SystemInformation.DragSize.Height / 2) return;
            dragging = true;
            lastClickAt = null;
            panel.IsOpen = false;
            Move(initial.Left + dx, initial.Top + dy, Forms.Screen.FromPoint(cursor));
        };
        grid.LostMouseCapture += (_, _) => ResetPointer();
        grid.MouseLeftButtonUp += (_, e) => {
            if (!grid.IsMouseCaptured) return;
            e.Handled = true;
            grid.ReleaseMouseCapture();
            if (dragging) {
                dragging = false;
                if (!GetWindowRect(handle, out var placed)) return;
                saved = new(placed.Left, placed.Top);
                File.WriteAllBytes(preference + ".tmp", JsonSerializer.SerializeToUtf8Bytes(saved));
                File.Move(preference + ".tmp", preference, true);
            } else if (IsDoubleClick(press)) {
                lastClickAt = null;
                panel.IsOpen = false;
                OpenMainWindow(PetPage.MainChat);
            } else {
                lastClick = press;
                lastClickAt = Environment.TickCount64;
                panel.IsOpen = !panel.IsOpen;
            }
            if (IsMouseOver) FollowPointer(e.GetPosition(sprite));
        };
    }

    private bool IsDoubleClick(System.Drawing.Point point) =>
        lastClickAt is long previous &&
        Environment.TickCount64 - previous <= Forms.SystemInformation.DoubleClickTime &&
        Math.Abs(point.X - lastClick.X) <= Forms.SystemInformation.DoubleClickSize.Width / 2 &&
        Math.Abs(point.Y - lastClick.Y) <= Forms.SystemInformation.DoubleClickSize.Height / 2;

    private IntPtr PanelMouse(IntPtr hwnd, int message, IntPtr wParam, IntPtr lParam, ref bool handled)
    {
        // The open WPF popup captures the second press even when it lands on the pet.
        const int leftButtonDown = 0x0201, leftButtonDoubleClick = 0x0203;
        if (usage.IsVisible && message is leftButtonDown or 0x0204 or 0x0207) {
            // A captured press outside the WPF popup dismisses just the quota card.
            var cursor = Forms.Cursor.Position;
            var position = panel.Child.PointFromScreen(new Point(cursor.X, cursor.Y));
            if (!new Rect(panel.Child.RenderSize).Contains(position)) {
                HideUsage();
                handled = true;
                return IntPtr.Zero;
            }
        }
        if (message is not (leftButtonDown or leftButtonDoubleClick)) return IntPtr.Zero;
        var point = Forms.Cursor.Position;
        if (GetAncestor(WindowFromPoint(point), 2) != handle || !IsDoubleClick(point)) return IntPtr.Zero;
        handled = true;
        lastClickAt = null;
        Dispatcher.BeginInvoke(() => {
            panel.IsOpen = false;
            OpenMainWindow(PetPage.MainChat);
        });
        return IntPtr.Zero;
    }

    private Border BuildPanel()
    {
        var body = new DockPanel();
        var heading = PanelText("", 12, FontWeights.SemiBold);
        var avatar = new System.Windows.Controls.Image { Width = 32, Height = 35, Margin = new Thickness(0, 0, 9, 0) };
        avatar.SetBinding(System.Windows.Controls.Image.SourceProperty, new System.Windows.Data.Binding(nameof(sprite.Source)) { Source = sprite });
        var more = PanelButton("⋯", 28, 36);
        var close = PanelButton("×", 36, 36);
        var menu = PetMenu(fromPanel: true);
        more.ContextMenu = menu;
        more.Click += (_, _) => {
            panel.StaysOpen = true;
            menu.PlacementTarget = more;
            menu.Placement = PlacementMode.Bottom;
            menu.IsOpen = true;
        };
        menu.Closed += (_, _) => panel.StaysOpen = false;
        panel.Closed += (_, _) => { if (menu.IsOpen) menu.IsOpen = false; };
        close.Click += (_, _) => panel.IsOpen = false;
        var header = new DockPanel { Margin = new Thickness(23, 19, 23, 17) };
        DockPanel.SetDock(close, Dock.Right);
        DockPanel.SetDock(usageButton, Dock.Right);
        DockPanel.SetDock(more, Dock.Right);
        header.Children.Add(close);
        header.Children.Add(usageButton);
        header.Children.Add(more);
        header.Children.Add(avatar);
        header.Children.Add(heading);
        DockPanel.SetDock(header, Dock.Top);
        body.Children.Add(header);

        var divider = new Border { Background = PanelLine, Height = 1, Margin = new Thickness(24, 0, 24, 0) };
        DockPanel.SetDock(divider, Dock.Top);
        body.Children.Add(divider);

        var openLabel = PanelText("", 12, FontWeights.Medium);
        var openContent = new DockPanel();
        var chatIcon = PanelText("\uE8F2", 13, FontWeights.Normal);
        chatIcon.FontFamily = new FontFamily("Segoe MDL2 Assets");
        chatIcon.Margin = new Thickness(0, 0, 8, 0);
        var arrow = PanelText("↗", 13, FontWeights.Normal);
        DockPanel.SetDock(arrow, Dock.Right);
        openContent.Children.Add(arrow);
        openContent.Children.Add(chatIcon);
        openContent.Children.Add(openLabel);
        var open = PanelButton(openContent, double.NaN, 42, footer: true);
        open.Margin = new Thickness(22, 9, 22, 20);
        open.Click += (_, _) => { panel.IsOpen = false; OpenMainWindow(PetPage.MainChat); };
        DockPanel.SetDock(open, Dock.Bottom);
        body.Children.Add(open);
        rows.Margin = new Thickness(22, 17, 22, 18);
        body.Children.Add(new ScrollViewer {
            Content = rows, VerticalScrollBarVisibility = ScrollBarVisibility.Hidden,
            HorizontalScrollBarVisibility = ScrollBarVisibility.Disabled
        });
        var card = new Border {
            Width = 352, Height = 380,
            Background = new RadialGradientBrush(Color.FromRgb(232, 239, 251), Color.FromRgb(250, 249, 245)) {
                Center = new Point(1, 0), GradientOrigin = new Point(1, 0), RadiusX = 0.8, RadiusY = 0.65
            },
            BorderBrush = Brushes.White, BorderThickness = new Thickness(1), CornerRadius = new CornerRadius(23),
            Child = new Grid { Children = { body, usage } }, Focusable = true, FocusVisualStyle = null
        };
        panel.Opened += (_, _) => {
            heading.Text = appearance?.Name(main.PetLanguage) ?? main.PetText("pet.title");
            openLabel.Text = string.Format(main.PetText("pet.chatWith"), heading.Text);
            close.ToolTip = main.PetText("pet.closePanel");
            usageButton.ToolTip = main.PetText("pet.usage");
            System.Windows.Automation.AutomationProperties.SetName(usageButton, (string)usageButton.ToolTip);
            more.ToolTip = main.PetText("pet.panelSettings");
            System.Windows.Automation.AutomationProperties.SetName(close, (string)close.ToolTip);
            System.Windows.Automation.AutomationProperties.SetName(more, (string)more.ToolTip);
            System.Windows.Automation.AutomationProperties.SetName(open, openLabel.Text);
            RenderPanel();
            card.Focus();
        };
        SetupUsage(card);
        return card;
    }

    private static TextBlock PanelText(string text, double size, FontWeight weight, Brush? color = null) => new() {
        Text = text, FontSize = size, FontWeight = weight, Foreground = color ?? PanelInk,
        VerticalAlignment = VerticalAlignment.Center, TextWrapping = TextWrapping.Wrap
    };

    private static Button PanelButton(object content, double width, double height, bool footer = false)
    {
        var border = new FrameworkElementFactory(typeof(Border));
        border.Name = "Chrome";
        border.SetValue(Border.CornerRadiusProperty, new CornerRadius(footer ? 12 : 9));
        border.SetValue(Border.BackgroundProperty, footer ? PanelWhite : Brushes.Transparent);
        if (footer) {
            border.SetValue(Border.BorderBrushProperty, PanelLine);
            border.SetValue(Border.BorderThicknessProperty, new Thickness(1));
            border.SetValue(Border.PaddingProperty, new Thickness(15, 0, 15, 0));
        }
        var presenter = new FrameworkElementFactory(typeof(ContentPresenter));
        presenter.SetValue(VerticalAlignmentProperty, VerticalAlignment.Center);
        presenter.SetValue(HorizontalAlignmentProperty, footer ? HorizontalAlignment.Stretch : HorizontalAlignment.Center);
        border.AppendChild(presenter);
        var template = new ControlTemplate(typeof(Button)) { VisualTree = border };
        var hover = new Trigger { Property = IsMouseOverProperty, Value = true };
        hover.Setters.Add(new Setter(Border.BackgroundProperty, PanelLine, "Chrome"));
        template.Triggers.Add(hover);
        return new Button { Content = content, Width = width, Height = height, Template = template,
            Foreground = PanelInk, FontSize = 17 };
    }

    internal void RefreshAppearance()
    {
        if (usage.IsVisible && usageIdentity != pets.Identity) HideUsage();
        Title = main.PetText("pet.title");
        var size = 104 * pets.Scale;
        var textScale = Math.Min(1, pets.Scale);
        label.FontSize = Math.Max(6, 11 * textScale);
        Width = size;
        Height = size + Math.Max(17, 24 * textScale);
        if (appearance != pets.Appearance) { appearance = pets.Appearance; Restart(); }
        RefreshLabel();
        if (handle != IntPtr.Zero && !dragging) Dispatcher.BeginInvoke(Place);
    }

    private void RefreshLabel()
    {
        var hovered = pointerInside || panel.IsOpen;
        labelDot.Fill = snapshot == null ? PanelMuted : Brushes.MediumSeaGreen;
        label.Text = hovered ? main.PetText("pet.viewMessages") : state switch {
            "waiting" => main.PetText("pet.action"),
            "working" => main.PetText("pet.work"),
            _ when counter.Visibility == Visibility.Visible => main.PetText("pet.result"),
            _ => appearance!.Name(main.PetLanguage)
        };
        labelPill.Visibility = pets.LabelAutoHide && !hovered ? Visibility.Hidden : Visibility.Visible;
    }

    private void ClearPanel()
    {
        lookup?.Cancel();
        lookup?.Dispose();
        lookup = null;
        approvalRows.Clear();
        rows.Children.Clear();
    }

    private async Task LoadApprovals(string identity, CancellationToken token)
    {
        // Do not put request details in notification previews or the read ledger.
        foreach (var group in approvalRows.GroupBy(row => row.Approval.Lookup)) {
            if (token.IsCancellationRequested) return;
            JsonElement result;
            try { result = await pets.ApprovalRequest(group.First().Approval, identity, token); }
            catch (Exception) { continue; } // Older gateways retain the review action.
            if (token.IsCancellationRequested || pets.Identity != identity) return;
            foreach (var row in group) {
                if (row.Approval.Context(result, main.PetLanguage == "en") is not { } context) continue;
                row.Caption.Text = context;
                row.Caption.Foreground = PanelInk;
                row.Allow.Click += async (_, _) => {
                    if (!token.IsCancellationRequested && panel.IsOpen)
                        await pets.ConfirmOnce(row.Approval, identity);
                };
                if (pets.ApprovalStatus(row.Approval) == null) row.Allow.Visibility = Visibility.Visible;
            }
        }
    }

    private void RefreshApprovals()
    {
        foreach (var row in approvalRows) {
            row.Allow.IsEnabled = pets.Confirming == null;
            if (pets.ApprovalStatus(row.Approval) is not { } status) continue;
            row.Allow.Visibility = Visibility.Collapsed;
            row.Status.Text = main.PetText(status);
            row.Status.Foreground = status == "pet.unconfirmed" ? Brushes.Firebrick : PanelMuted;
            row.Status.Visibility = Visibility.Visible;
        }
    }

    private void RenderPanel()
    {
        ClearPanel();
        void Empty(string message, string icon) {
            var state = new StackPanel { Margin = new Thickness(0, 38, 0, 0) };
            var glyph = PanelText(icon, 24, FontWeights.Light, Brushes.SteelBlue);
            glyph.FontFamily = new FontFamily("Segoe MDL2 Assets");
            glyph.HorizontalAlignment = HorizontalAlignment.Center;
            var caption = PanelText(main.PetText(message), 12, FontWeights.Normal);
            caption.TextAlignment = TextAlignment.Center;
            caption.Margin = new Thickness(0, 12, 0, 0);
            state.Children.Add(glyph);
            state.Children.Add(caption);
            rows.Children.Add(state);
        }
        TextBlock Section(string key, int count) {
            var section = PanelText(main.PetText(key) + "   " + count, 11, FontWeights.Medium, PanelMuted);
            section.Margin = new Thickness(0, rows.Children.Count > 0 ? 10 : 0, 0, 6);
            return section;
        }
        Border ItemCard(UIElement child) => new() {
            Child = child, Background = PanelWhite, BorderBrush = PanelLine, BorderThickness = new Thickness(1),
            CornerRadius = new CornerRadius(14), Padding = new Thickness(14, 10, 14, 10), Margin = new Thickness(0, 0, 0, 6)
        };
        if (snapshot is not { } current) { Empty("pet.unavailable", "\uE871"); return; }
        var work = current.GetProperty("activeWork").EnumerateArray().ToArray();
        var running = current.GetProperty("runningCount").GetInt32();
        var queued = current.GetProperty("queuedCount").GetInt32();
        var identity = pets.Identity;
        foreach (var group in current.GetProperty("items").EnumerateArray().Where(item => !pets.IsResultRead(item))
            .GroupBy(i => i.GetProperty("requiresAction").GetBoolean())
            .OrderByDescending(g => g.Key)) {
            rows.Children.Add(Section(group.Key ? "pet.action" : "pet.result", group.Count()));
            foreach (var item in group) {
                var content = new StackPanel { Margin = new Thickness(0, 10, 0, 10) };
                var (title, summary) = InstalledRuntime.AttentionCopy(item, main.PetLanguage);
                var isApproval = item.TryGetProperty("kind", out var kind) && kind.GetString() == "approval";
                if (isApproval) content.Children.Add(PanelText(PetApproval.Source(item, main.PetLanguage == "en"), 11, FontWeights.Normal, PanelMuted));
                content.Children.Add(PanelText(title, 13, FontWeights.Medium));
                var caption = PanelText(summary ?? "", 12, FontWeights.Normal, PanelMuted);
                if (isApproval || !string.IsNullOrWhiteSpace(summary)) {
                    caption.Margin = new Thickness(0, 4, 0, 0);
                    content.Children.Add(caption);
                }
                var message = PanelButton(content, double.NaN, double.NaN, footer: true);
                message.Margin = new Thickness(0, 0, 0, 6);
                System.Windows.Automation.AutomationProperties.SetName(message, title);
                message.Click += (_, _) => {
                    panel.IsOpen = false;
                    if (identity == null || identity != pets.Identity) return;
                    if (pets.MarkResultsRead([item])) Update(snapshot);
                    OpenMainWindow(PetPage.MainChat, item, identity);
                };
                if (!isApproval) { rows.Children.Add(message); continue; }
                var card = new StackPanel();
                var review = PanelText(main.PetText("pet.review") + " ↗", 12, FontWeights.Medium, Brushes.SteelBlue);
                review.Margin = new Thickness(0, 6, 0, 0);
                content.Children.Add(review);
                System.Windows.Automation.AutomationProperties.SetName(message, title + " " + review.Text);
                card.Children.Add(message);
                if (identity != null && PetApproval.FromItem(item) is { } approval) {
                    var status = PanelText("", 12, FontWeights.Medium, PanelMuted);
                    status.Visibility = Visibility.Collapsed;
                    var allow = new Button { Content = main.PetText("pet.approve"), Visibility = Visibility.Collapsed,
                        HorizontalAlignment = HorizontalAlignment.Right, Padding = new Thickness(12, 5, 12, 5),
                        Background = Brushes.SteelBlue, Foreground = Brushes.White, BorderThickness = new Thickness(0) };
                    approvalRows.Add(new(approval, caption, allow, status));
                    card.Children.Add(allow);
                    card.Children.Add(status);
                }
                rows.Children.Add(ItemCard(card));
            }
        }
        if (identity != null && approvalRows.Count > 0) {
            RefreshApprovals();
            lookup = new();
            _ = LoadApprovals(identity, lookup.Token);
        }
        if (running > 0 || work.Length > 0 || queued > 0) {
            var content = new StackPanel();
            var section = PanelText(main.PetText("pet.work") + "   " + running, 11, FontWeights.Medium, PanelMuted);
            content.Children.Add(section);
            foreach (var item in work) {
                bool goal = item.TryGetProperty("goalId", out _);
                var row = new DockPanel { Margin = new Thickness(0, 7, 0, 0) };
                var glyph = PanelText(goal ? "\uE73A" : "\uE8F2", 15, FontWeights.Normal);
                glyph.FontFamily = new FontFamily("Segoe MDL2 Assets");
                glyph.HorizontalAlignment = HorizontalAlignment.Center;
                var icon = new Border { Width = 27, Height = 27, CornerRadius = new CornerRadius(14),
                    Background = PanelLine, Child = glyph, Margin = new Thickness(0, 8, 8, 0) };
                DockPanel.SetDock(icon, Dock.Left);
                row.Children.Add(icon);
                var title = goal ? "Goal · " + item.GetProperty("title").GetString() : main.PetText("pet.openMainTitle");
                row.Children.Add(PanelText(title, 12, FontWeights.SemiBold));
                content.Children.Add(row);
            }
            if (queued > 0) content.Children.Add(PanelText(main.PetText("pet.queued") + " · " + queued, 11, FontWeights.Normal, PanelMuted));
            rows.Children.Add(ItemCard(content));
        }
        if (rows.Children.Count == 0) Empty("pet.empty", "\uE73E");
    }

    private ContextMenu PetMenu(bool fromPanel = false)
    {
        var menu = new ContextMenu();
        if (!SystemParameters.HighContrast) StylePetMenu(menu);
        var chat = new MenuItem();
        var mute = new MenuItem();
        var manage = new MenuItem();
        var hide = new MenuItem();
        menu.Items.Add(chat);
        menu.Items.Add(mute);
        menu.Items.Add(manage);
        menu.Items.Add(hide);
        string? identity = null;
        bool resume = false;
        menu.Opened += (_, _) => {
            lastClickAt = null;
            if (!fromPanel) panel.IsOpen = false;
            identity = pets.Identity;
            resume = pets.IsMuted;
            chat.Header = main.PetText("pet.open");
            mute.Header = main.PetText(resume ? "pet.resume" : "pet.mute");
            mute.IsEnabled = identity != null;
            manage.Header = main.PetText("pet.manage");
            hide.Header = main.PetText("tray.hidePet");
        };
        chat.Click += (_, _) => { panel.IsOpen = false; OpenMainWindow(PetPage.MainChat); };
        manage.Click += (_, _) => { panel.IsOpen = false; OpenMainWindow(PetPage.Settings); };
        mute.Click += (_, _) => {
            if (identity == null || identity != pets.Identity) return;
            try {
                pets.SetMuted(!resume);
            } catch (Exception error) when (error is IOException or UnauthorizedAccessException) {
                MessageBox.Show(this, main.PetText("pet.preferenceSaveFailed"), Title);
            }
        };
        hide.Click += (_, _) => main.SetPetVisibility(false);
        return menu;
    }

    private static void StylePetMenu(ContextMenu menu)
    {
        var surface = new FrameworkElementFactory(typeof(Border));
        surface.SetValue(Border.BackgroundProperty, Brushes.White);
        surface.SetValue(Border.BorderBrushProperty, PanelLine);
        surface.SetValue(Border.BorderThicknessProperty, new Thickness(1));
        surface.SetValue(Border.CornerRadiusProperty, new CornerRadius(12));
        surface.SetValue(Border.PaddingProperty, new Thickness(5));
        surface.SetValue(MarginProperty, new Thickness(8));
        surface.SetValue(EffectProperty, new System.Windows.Media.Effects.DropShadowEffect {
            Color = Color.FromRgb(43, 54, 71), BlurRadius = 13, ShadowDepth = 2, Opacity = 0.21
        });
        surface.AppendChild(new FrameworkElementFactory(typeof(ItemsPresenter)));
        menu.Template = new ControlTemplate(typeof(ContextMenu)) { VisualTree = surface };

        var row = new FrameworkElementFactory(typeof(Border));
        row.Name = "Row";
        row.SetValue(Border.BackgroundProperty, Brushes.Transparent);
        row.SetValue(Border.CornerRadiusProperty, new CornerRadius(7));
        row.SetValue(Border.PaddingProperty, new Thickness(12, 6, 12, 6));
        row.SetValue(MinHeightProperty, 32.0);
        row.SetValue(MinWidthProperty, 148.0);
        var caption = new FrameworkElementFactory(typeof(ContentPresenter));
        caption.SetValue(ContentPresenter.ContentSourceProperty, "Header");
        caption.SetValue(VerticalAlignmentProperty, VerticalAlignment.Center);
        caption.SetValue(TextElement.ForegroundProperty, PanelInk);
        row.AppendChild(caption);
        var template = new ControlTemplate(typeof(MenuItem)) { VisualTree = row };
        var highlight = new Trigger { Property = MenuItem.IsHighlightedProperty, Value = true };
        highlight.Setters.Add(new Setter(Border.BackgroundProperty,
            new SolidColorBrush(Color.FromRgb(234, 242, 253)), "Row"));
        template.Triggers.Add(highlight);
        var disabled = new Trigger { Property = IsEnabledProperty, Value = false };
        disabled.Setters.Add(new Setter(OpacityProperty, 0.45, "Row"));
        template.Triggers.Add(disabled);
        var items = new Style(typeof(MenuItem));
        items.Setters.Add(new Setter(Control.FontSizeProperty, 13.0));
        items.Setters.Add(new Setter(Control.TemplateProperty, template));
        menu.ItemContainerStyle = items;
    }

    private void OpenMainWindow(PetPage page, JsonElement? item = null, string? identity = null)
    {
        var screen = Forms.Screen.FromHandle(handle);
        var mainHandle = new WindowInteropHelper(main).Handle;
        if (Forms.Screen.FromHandle(mainHandle).DeviceName != screen.DeviceName)
        {
            bool maximized = main.WindowState == WindowState.Maximized;
            main.WindowState = WindowState.Normal;
            if (GetWindowRect(mainHandle, out var bounds))
            {
                var area = screen.WorkingArea;
                var x = area.Left + Math.Max(0, (area.Width - (bounds.Right - bounds.Left)) / 2);
                var y = area.Top + Math.Max(0, (area.Height - (bounds.Bottom - bounds.Top)) / 2);
                SetWindowPos(mainHandle, IntPtr.Zero, x, y, 0, 0, 0x15);
            }
            if (maximized) main.WindowState = WindowState.Maximized;
        }
        if (item is { } target && identity != null) main.OpenPetAttention(target, identity);
        else main.OpenPetPage(page);
        if (!main.IsActive)
        {
            // A non-activating pet can receive the click while another app owns the foreground.
            // Raise the restored window for this click without leaving it permanently on top.
            main.Topmost = true;
            main.Topmost = false;
            main.Activate();
        }
    }

    private static IntPtr MouseActivate(IntPtr hwnd, int message, IntPtr wParam, IntPtr lParam, ref bool handled)
    {
        if (message != 0x0021) return IntPtr.Zero; // WM_MOUSEACTIVATE
        handled = true;
        return new IntPtr(3); // MA_NOACTIVATE preserves the foreground application during drag.
    }

    private void Place()
    {
        var screen = saved == null ? Forms.Screen.FromPoint(Forms.Cursor.Position) :
            Forms.Screen.FromPoint(new(saved.X,saved.Y));
        Move(saved?.X ?? screen.WorkingArea.Right - 128, saved?.Y ?? screen.WorkingArea.Bottom - 128,screen);
    }
    private void Move(int x, int y, Forms.Screen screen)
    {
        if (!GetWindowRect(handle, out var rect)) return;
        var area = screen.WorkingArea;
        SetWindowPos(handle, IntPtr.Zero, Math.Clamp(x,area.Left,Math.Max(area.Left,area.Right - (rect.Right-rect.Left))),
            Math.Clamp(y,area.Top,Math.Max(area.Top,area.Bottom - (rect.Bottom-rect.Top))),0,0,0x15);
    }
    internal void RefreshViewedConversation()
    {
        if (snapshot != null && main.ViewedCompanionConversation != null) Update(snapshot);
    }
    private void Update(JsonElement? next)
    {
        var changed = snapshot?.GetProperty("cursor").GetString() != next?.GetProperty("cursor").GetString();
        snapshot = next;
        if (covered && IsVisible && !Covered()) Restart();
        var items = next?.GetProperty("items");
        if (items is { } values && main.ViewedCompanionConversation is { } conversation) {
            changed |= pets.MarkResultsRead(values.EnumerateArray().Where(item =>
                item.GetProperty("conversationId").GetString() == conversation));
        }
        if (panel.IsOpen && changed) RenderPanel();
        int count = items?.EnumerateArray().Count(i => i.GetProperty("requiresAction").GetBoolean()) ?? 0;
        bool hasResult = items?.EnumerateArray().Any(item => !pets.IsResultRead(item)) == true;
        counter.Visibility = hasResult ? Visibility.Visible : Visibility.Collapsed;
        counter.Background = count > 0 ? Brushes.IndianRed : Brushes.SteelBlue;
        badge.Text = count > 99 ? "99+" : count > 0 ? count.ToString() : "•";
        var activity = count > 0 ? "waiting" : next?.GetProperty("runningCount").GetInt32() > 0 ? "working" : "idle";
        if (activity != state) { state = activity; Restart(); }
        RefreshLabel();
    }
    private void FollowPointer(Point point)
    {
        if (!SystemParameters.ClientAreaAnimation || Mouse.Captured == Content || panel.IsOpen) return;
        pointerScale.ScaleX = pointerScale.ScaleY = 1.025;
        var frames = appearance?.LookDirections;
        var x = point.X - sprite.ActualWidth / 2;
        var y = sprite.ActualHeight / 2 - point.Y;
        BitmapSource? frame = null;
        PetAppearance.Frame[]? forwardAnimation = null;
        if (frames == null || x * x + y * y < 144)
        {
            frame = appearance?.LookForwardFrame;
            forwardAnimation = appearance?.LookForwardAnimation;
        }
        else
        {
            var direction = (int)Math.Round((Math.Atan2(x, y) / (2 * Math.PI) + 1) * frames.Length) % frames.Length;
            frame = frames[direction];
        }
        if (lookFrame == frame) return;
        if (frame == null) { Restart(); return; }
        lookFrame = frame;
        animation.Stop();
        sprite.Source = frame;
        if (forwardAnimation != null)
        {
            clip = forwardAnimation;
            index = 0;
            ScheduleFrame();
        }
    }
    private void ResetPointer()
    {
        double scale = !SystemParameters.ClientAreaAnimation ? 1 : Mouse.Captured == Content ? 0.98 : 1;
        pointerScale.ScaleX = pointerScale.ScaleY = scale;
        if (lookFrame != null) Restart();
    }
    private void SettingsChanged(object? sender, PropertyChangedEventArgs e) =>
        Dispatcher.BeginInvoke(() => { ResetPointer(); Restart(); });
    private void Restart()
    {
        lookFrame = null;
        animation.Stop(); index = 0; clip = appearance!.Clip(state); sprite.Source = clip[0].Image;
        covered = false;
        ScheduleFrame();
    }
    private bool Covered()
    {
        if (!GetWindowRect(handle, out var r)) return false;
        var other = GetAncestor(WindowFromPoint(new((r.Left+r.Right)/2,(r.Top+r.Bottom)/2)),2);
        if (other == handle || !GetWindowRect(other, out var bounds) || bounds.Left > r.Left || bounds.Top > r.Top ||
            bounds.Right < r.Right || bounds.Bottom < r.Bottom) return false;
        // A click through a transparent part of our sprite can also hit a window behind us.
        for (var above = GetWindow(handle, 3); above != IntPtr.Zero; above = GetWindow(above, 3))
            if (above == other) return true;
        return false;
    }
    private void ScheduleFrame()
    {
        if (!IsVisible || !SystemParameters.ClientAreaAnimation) return;
        var current = clip[index].Image;
        var delay = clip[index].Ms;
        for (int step = 1; step < clip.Length; step++) {
            var next = (index + step) % clip.Length;
            if (clip[next].Image != current) {
                index = next;
                animation.Interval = TimeSpan.FromMilliseconds(delay);
                animation.Start();
                return;
            }
            delay += clip[next].Ms;
        }
    }
    private void Advance()
    {
        animation.Stop();
        if (!IsVisible || !SystemParameters.ClientAreaAnimation) return;
        if (covered = Covered()) return;
        sprite.Source = clip[index].Image;
        ScheduleFrame();
    }
    protected override void OnClosed(EventArgs e)
    {
        panel.IsOpen = false;
        ClearPanel();
        pets.Changed -= RefreshAppearance;
        pets.AttentionChanged -= Update;
        pets.ApprovalChanged -= RefreshApprovals;
        hoverExit.Stop(); animation.Stop(); SystemParameters.StaticPropertyChanged -= SettingsChanged; base.OnClosed(e);
    }
}
