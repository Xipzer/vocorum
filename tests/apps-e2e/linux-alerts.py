# The part of a Linux desktop that shows alerts, for the test: writes what is shown and closed, and presses the one whose
# number stands in <dir>/press.
import os, sys
import dbus, dbus.service, dbus.mainloop.glib
from gi.repository import GLib

NAME, PATH = "org.freedesktop.Notifications", "/org/freedesktop/Notifications"
say = lambda *words: print(*words, sep="\t", flush=True)


class Alerts(dbus.service.Object):
    last = 0
    pressable = set()

    @dbus.service.method(NAME, in_signature="susssasa{sv}i", out_signature="u")
    def Notify(self, app, replaces, icon, title, body, actions, hints, timeout):
        Alerts.last = int(replaces) or Alerts.last + 1
        if "default" in actions:
            self.pressable.add(Alerts.last)
        say("shown", Alerts.last, f"{title} {body}".replace("\n", " "), app, hints.get("desktop-entry", ""), hints.get("image-data", [0])[0])
        return Alerts.last

    @dbus.service.method(NAME, in_signature="u")
    def CloseNotification(self, id):
        say("closed", int(id))
        self.NotificationClosed(id, 3)

    @dbus.service.method(NAME, out_signature="as")
    def GetCapabilities(self):
        return ["actions", "body"]

    @dbus.service.method(NAME, out_signature="ssss")
    def GetServerInformation(self):
        return ("test", "vocorum", "1", "1.2")

    @dbus.service.signal(NAME, signature="uu")
    def NotificationClosed(self, id, reason):
        pass

    @dbus.service.signal(NAME, signature="us")
    def ActionInvoked(self, id, action):
        pass

    def look(self):
        file = os.path.join(sys.argv[1], "press")
        if os.path.exists(file):
            id = int(open(file).read())
            os.remove(file)
            say("pressed", id)
            if id in self.pressable:
                self.ActionInvoked(id, "default")
        return True


dbus.mainloop.glib.DBusGMainLoop(set_as_default=True)
bus = dbus.SessionBus()
name = dbus.service.BusName(NAME, bus)
alerts = Alerts(bus, PATH)
GLib.timeout_add(100, alerts.look)
GLib.MainLoop().run()
